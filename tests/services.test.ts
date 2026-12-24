import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { unzipSync, zipSync, strToU8 } from 'fflate';
import { createNodeDb } from './helpers/nodeDb';
import { createMemoryFileStore, type MemoryFileStore } from './helpers/memoryStore';
import { migrate } from '../src/db/schema';
import { Repo } from '../src/db/repo';
import { parseWorkbook } from '../src/core/xlsx/reader';
import { extractStockRows } from '../src/core/import';
import { colToIndex } from '../src/core/xlsx/xml';
import { MANIFEST_MAPPING, REQUISITION_MAPPING } from '../src/core/xlsx/templates';
import { operationWarnings } from '../src/core/validation';
import { TEMPLATE_FILES, docBackupPath } from '../src/services/fileStore';
import {
  ValidationError,
  backupStock,
  cancelOperation,
  confirmSentPrinted,
  finalizeOperation,
  generateStockExport,
  removeOperationSignature,
  saveOperationSignature,
  signerFields,
} from '../src/services/operations';
import type { Operation, OperationItem, OperationType, StockEntry } from '../src/core/types';

const ROOT = path.resolve(__dirname, '..');
const ROMANEIO = new Uint8Array(fs.readFileSync(path.join(ROOT, 'assets/modelos/romaneio_fora_de_estoque_FOR-ALM-012.xlsx')));
const REQUISICAO = new Uint8Array(fs.readFileSync(path.join(ROOT, 'assets/modelos/requisicao_interna.xlsx')));
const SIGNATURE = new Uint8Array(fs.readFileSync(path.join(ROOT, 'tests/fixtures/signature.png')));

interface Env {
  repo: Repo;
  fs: MemoryFileStore;
  wh: Record<string, number>;
}

async function setup(): Promise<Env> {
  const db = createNodeDb();
  await migrate(db);
  const repo = new Repo(db);
  const fsMem = createMemoryFileStore();
  await fsMem.write(TEMPLATE_FILES.requisition, REQUISICAO);
  await fsMem.write(TEMPLATE_FILES.manifest, ROMANEIO);
  await repo.upsertTemplate('requisition', TEMPLATE_FILES.requisition, JSON.stringify(REQUISITION_MAPPING));
  await repo.upsertTemplate('manifest', TEMPLATE_FILES.manifest, JSON.stringify(MANIFEST_MAPPING));
  await repo.replaceStock(
    [
      { code: '000042', description: 'Parafuso sextavado', quantity: 10, unit: 'UN', warehouseName: 'ALMOX CENTRAL' },
      { code: '000043', description: 'Arruela lisa', quantity: 25, unit: 'UN', warehouseName: 'ALMOX CENTRAL' },
      { code: '000046', description: 'Broca aço rápido', quantity: 6, unit: 'UN', warehouseName: 'ALMOX CENTRAL' },
      { code: '000044', description: 'Cabo flexível', quantity: 4, unit: 'M', warehouseName: 'OFICINA' },
      { code: '000046', description: 'Broca aço rápido', quantity: 2, unit: 'UN', warehouseName: 'OFICINA' },
    ],
    { fileName: 'estoque.xlsx', mappingJson: '{}' },
  );
  await repo.replaceSap(
    [
      { code: '000042', description: 'Parafuso sextavado', unitPrice: 1.5, unit: 'UN' },
      { code: '000099', description: 'Item novo', unitPrice: 3.25, unit: 'UN' },
    ],
    { fileName: 'sap.xlsx', mappingJson: '{}' },
  );
  const whs = await repo.listWarehouses(false);
  const wh: Record<string, number> = {};
  for (const w of whs) wh[w.name] = w.id;
  return { repo, fs: fsMem, wh };
}

function stockItem(entry: StockEntry, quantity?: number, extra: Partial<OperationItem> = {}): OperationItem {
  return {
    position: 1,
    code: entry.code,
    description: entry.description,
    quantity: quantity ?? entry.quantity,
    unit: entry.unit,
    costCenter: '',
    application: '',
    unitPrice: null,
    source: 'stock',
    warehouseId: entry.warehouseId,
    ...extra,
  };
}

async function entry(env: Env, code: string, warehouse: string): Promise<StockEntry> {
  const all = await env.repo.getStockEntries([code]);
  const found = all.find((e) => e.warehouseId === env.wh[warehouse]);
  if (!found) throw new Error(`Sem estoque de ${code} em ${warehouse}`);
  return found;
}

async function makeDraft(
  env: Env,
  type: OperationType,
  patch: Partial<Operation>,
  items: Partial<OperationItem>[],
): Promise<Operation> {
  const id = await env.repo.createOperation(type, patch.operationDate ?? '2026-12-20');
  const op = (await env.repo.getOperation(id))!;
  Object.assign(op, patch);
  op.items = items.map((it, i) => ({
    position: i + 1,
    code: '',
    description: '',
    quantity: 1,
    unit: 'UN',
    costCenter: '',
    application: '',
    unitPrice: null,
    source: 'stock',
    warehouseId: null,
    ...it,
  }));
  await env.repo.saveDraft(op);
  return (await env.repo.getOperation(id))!;
}

function cellsOf(bytes: Uint8Array, sheetName?: string) {
  const wb = parseWorkbook(bytes);
  const name = sheetName ?? wb.sheetNames[0];
  const sheet = wb.sheets[name];
  assert.ok(sheet, `planilha ${name}`);
  const cell = (ref: string): string => {
    const row = Number(ref.replace(/\D+/g, ''));
    const col = colToIndex(ref.replace(/\d+/g, ''));
    const r = sheet.rows.find((x) => x.rowNumber === row);
    return r?.cells[col] ?? '';
  };
  return { wb, sheet, cell };
}

function archiveInfo(bytes: Uint8Array) {
  const files = unzipSync(bytes);
  const names = Object.keys(files);
  const media = names.filter((n) => /^xl\/media\//.test(n));
  const drawings = names.filter((n) => /^xl\/drawings\/drawing\d+\.xml$/.test(n));
  const dec = new TextDecoder();
  const anchors = drawings.reduce((sum, d) => sum + (dec.decode(files[d]).match(/<xdr:twoCellAnchor\b/g)?.length ?? 0), 0);
  return { names, media, drawings, anchors };
}

function isValidation(pred: (e: ValidationError) => boolean) {
  return (err: unknown) => {
    assert.ok(err instanceof ValidationError, `esperava ValidationError, veio ${String(err)}`);
    return err instanceof ValidationError && pred(err);
  };
}

test('T3/T7/T9 baixa: rascunho → finalizar gera Excel assinado sem mexer no estoque → confirmar baixa → cancelar reverte', async () => {
  const env = await setup();
  const { repo, fs: files } = env;
  const parafuso = await entry(env, '000042', 'ALMOX CENTRAL');
  const arruela = await entry(env, '000043', 'ALMOX CENTRAL');
  const op = await makeDraft(
    env,
    'withdrawal',
    { originWarehouse: 'ALMOX CENTRAL', requesterName: 'Ana Solicitante', authorizerName: 'Bruno Autoriza', clerkName: 'Carla Almoxarife' },
    [stockItem(parafuso, 3), stockItem(arruela, 5, { costCenter: 'CC-10', application: 'Manutenção' })],
  );
  assert.deepEqual(signerFields(op).map((f) => f.label), ['Solicitante', 'Autorizada por', 'Almoxarife']);

  await saveOperationSignature(repo, files, op.id, 'requester', SIGNATURE);
  await saveOperationSignature(repo, files, op.id, 'authorizer', SIGNATURE);
  await saveOperationSignature(repo, files, op.id, 'clerk', SIGNATURE);
  assert.ok(await files.exists(`signatures/op_${op.id}_clerk.png`));

  const when = new Date(2026, 11, 20, 14, 35, 0);
  const fin = await finalizeOperation(repo, files, op.id, when);
  assert.equal(fin.fileName, 'baixa_20261220_1435.xlsx');
  assert.equal(fin.filePath, 'generated/baixa_20261220_1435.xlsx');
  assert.equal(fin.pages, 1);
  assert.equal(fin.operation.status, 'finalized');
  assert.equal(fin.operation.stockApplied, false);
  assert.ok(fin.operation.finalizedAt);
  assert.ok(await files.exists(fin.filePath));
  assert.deepEqual(await files.read(docBackupPath(fin.fileName)), await files.read(fin.filePath));

  // finalizar não altera estoque nem cria backup de estoque
  assert.equal((await entry(env, '000042', 'ALMOX CENTRAL')).quantity, 10);
  assert.equal((await repo.listBackups()).length, 0);

  const bytes = await files.read(fin.filePath);
  const { wb, cell } = cellsOf(bytes, 'Requisição Interna');
  assert.deepEqual(wb.sheetNames, ['Requisição Interna']);
  assert.match(cell('Q3'), /20\/12\/2026/);
  assert.match(cell('T3'), /20\/12\/2026/);
  assert.equal(cell('A5'), '3');
  assert.equal(cell('C5'), 'UN');
  assert.equal(cell('D5'), '000042');
  assert.equal(cell('G5'), 'Parafuso sextavado');
  assert.equal(cell('A6'), '5');
  assert.equal(cell('D6'), '000043');
  assert.equal(cell('Q6'), 'CC-10');
  assert.equal(cell('T6'), 'Manutenção');
  assert.equal(cell('G7'), '', 'linha 7 vazia');
  const info = archiveInfo(bytes);
  assert.equal(info.media.length, 4, 'logotipo + 3 imagens de assinatura');
  assert.equal(info.anchors, 4, 'logotipo + 3 âncoras de assinatura');

  // não pode finalizar de novo
  await assert.rejects(() => finalizeOperation(repo, files, op.id, when), /rascunho/);

  // confirmar baixa
  const sentAt = new Date(2026, 11, 20, 15, 0, 0);
  const sent = await confirmSentPrinted(repo, files, op.id, sentAt);
  assert.equal(sent.status, 'sent_printed');
  assert.equal(sent.stockApplied, true);
  assert.equal(sent.sentAt, sentAt.toISOString());
  assert.equal((await entry(env, '000042', 'ALMOX CENTRAL')).quantity, 7);
  assert.equal((await entry(env, '000043', 'ALMOX CENTRAL')).quantity, 20);
  assert.equal(sent.stockEffect?.changes.length, 2);
  assert.deepEqual(
    sent.stockEffect?.changes.map((c) => [c.code, c.warehouseName, c.before, c.after, c.existedBefore]),
    [
      ['000042', 'ALMOX CENTRAL', 10, 7, true],
      ['000043', 'ALMOX CENTRAL', 25, 20, true],
    ],
  );
  const backups = await repo.listBackups();
  assert.equal(backups.length, 1);
  assert.equal(backups[0].operationId, op.id);
  const backupJson = JSON.parse(new TextDecoder().decode(await files.read(backups[0].filePath)));
  assert.equal(backupJson.reason, 'apply_withdrawal');
  const before42 = backupJson.items.find((i: { code: string }) => i.code === '000042');
  assert.equal(before42.quantity, 10);

  // confirmar duas vezes não baixa de novo
  await assert.rejects(() => confirmSentPrinted(repo, files, op.id), /finalizada/);
  assert.equal((await entry(env, '000042', 'ALMOX CENTRAL')).quantity, 7);
  assert.equal((await repo.listBackups()).length, 1);

  // cancelar revertendo o estoque
  const cancelAt = new Date(2026, 11, 20, 16, 0, 0);
  const cancelled = await cancelOperation(repo, files, op.id, true, cancelAt);
  assert.equal(cancelled.operation.status, 'cancelled');
  assert.equal(cancelled.operation.stockApplied, false);
  assert.equal(cancelled.operation.stockEffect?.revertedAt, cancelAt.toISOString());
  assert.equal(cancelled.operation.stockEffect?.appliedAt, sentAt.toISOString());
  assert.equal(cancelled.operation.stockEffect?.changes.length, 2, 'mantém o registro das alterações');
  assert.deepEqual(cancelled.warnings, []);
  assert.equal((await entry(env, '000042', 'ALMOX CENTRAL')).quantity, 10);
  assert.equal((await entry(env, '000043', 'ALMOX CENTRAL')).quantity, 25);
  assert.equal((await repo.listBackups()).length, 2);
  assert.equal((await repo.listBackups())[0].reason, 'revert_operation');
  await assert.rejects(() => cancelOperation(repo, files, op.id, true), /já foi cancelada/);
});

test('T3 validações: saldo insuficiente, campos obrigatórios, estoque alterado, duplicado e modelo ausente', async () => {
  const env = await setup();
  const { repo, fs: files } = env;
  const parafuso = await entry(env, '000042', 'ALMOX CENTRAL');
  const nomeado: Partial<Operation> = { originWarehouse: 'ALMOX CENTRAL', requesterMode: 'site', requesterText: 'Obra Teste', requesterName: 'Ana', authorizerName: 'Bruno', clerkName: 'Carla' };

  const grande = await makeDraft(env, 'withdrawal', nomeado, [stockItem(parafuso, 20)]);
  await assert.rejects(
    () => finalizeOperation(repo, files, grande.id),
    isValidation((e) => e.errors.some((m) => m.includes('maior que o saldo'))),
  );
  assert.equal(await files.exists('generated'), false);
  await assert.rejects(() => confirmSentPrinted(repo, files, grande.id), /finalizada/);

  const semNomes = await makeDraft(env, 'withdrawal', { originWarehouse: '', originScope: 'specific' }, [stockItem(parafuso, 1)]);
  assert.deepEqual(operationWarnings(semNomes), []);
  await assert.rejects(
    () => finalizeOperation(repo, files, semNomes.id),
    isValidation((e) => {
      const msg = e.errors.join('\n');
      return (
        !msg.includes('Adicione ao menos um item') &&
        msg.includes('Escolha o depósito de origem') &&
        msg.includes('Solicitante: falta o nome.') &&
        msg.includes('Solicitante: falta a assinatura.') &&
        msg.includes('Almoxarife: falta o nome ou a assinatura.')
      );
    }),
  );

  const vazio = await makeDraft(env, 'withdrawal', nomeado, []);
  await assert.rejects(
    () => finalizeOperation(repo, files, vazio.id),
    isValidation((e) => e.errors.some((m) => m.includes('Adicione ao menos um item'))),
  );

  const duplicado = await makeDraft(env, 'withdrawal', nomeado, [stockItem(parafuso, 2), stockItem(parafuso, 3)]);
  await assert.rejects(
    () => finalizeOperation(repo, files, duplicado.id),
    isValidation((e) => e.errors.some((m) => m.includes('repetido'))),
  );

  // rascunho válido, mas o estoque é reimportado sem o item
  const sumiu = await makeDraft(env, 'withdrawal', nomeado, [stockItem(parafuso, 2)]);
  await repo.replaceStock(
    [{ code: '000050', description: 'Outro', quantity: 1, unit: 'UN', warehouseName: 'ALMOX CENTRAL' }],
    { fileName: 'novo.xlsx', mappingJson: '{}' },
  );
  await assert.rejects(
    () => finalizeOperation(repo, files, sumiu.id),
    isValidation((e) => e.errors.some((m) => m.includes('não está mais no estoque'))),
  );

  // sem modelo configurado
  const db2 = createNodeDb();
  await migrate(db2);
  const repo2 = new Repo(db2);
  const fs2 = createMemoryFileStore({ [TEMPLATE_FILES.requisition]: REQUISICAO });
  const id2 = await repo2.createOperation('withdrawal', '2026-12-20');
  const op2 = (await repo2.getOperation(id2))!;
  Object.assign(op2, { originWarehouse: 'X', requesterMode: 'site', requesterText: 'X', requesterName: 'A', authorizerName: 'B', clerkName: 'C' });
  await repo2.replaceStock([{ code: '1', description: 'D', quantity: 5, unit: 'UN', warehouseName: 'X' }], { fileName: 'e.xlsx', mappingJson: '{}' });
  const e = (await repo2.getStockEntries(['1']))[0];
  op2.items = [stockItem(e, 1)];
  await repo2.saveDraft(op2);
  await assert.rejects(() => finalizeOperation(repo2, fs2, id2), /Modelo Excel não configurado/);
  await repo2.upsertTemplate('requisition', 'templates/sumiu.xlsx', '{}');
  await assert.rejects(() => finalizeOperation(repo2, fs2, id2), /Arquivo do modelo Excel não encontrado/);
});

test('T3/T7/T9 transferência interna: cria item no destino, soma no existente, retorno externo e reversão', async () => {
  const env = await setup();
  const { repo, fs: files } = env;
  const arruela = await entry(env, '000043', 'ALMOX CENTRAL');
  const broca = await entry(env, '000046', 'ALMOX CENTRAL');
  const op = await makeDraft(
    env,
    'transfer',
    {
      operationDate: '2026-12-21',
      originWarehouse: 'ALMOX CENTRAL',
      destinationWarehouse: 'OFICINA',
      requesterMode: 'site',
      requesterText: 'Obra Teste',
      requesterName: 'Ana',
      authorizerName: 'Bruno',
      clerkName: 'Carla',
    },
    [stockItem(arruela, 25, { application: 'Reposição oficina' }), stockItem(broca, 6)],
  );
  const fin = await finalizeOperation(repo, files, op.id, new Date(2026, 11, 21, 9, 5, 0));
  assert.equal(fin.fileName, 'transferencia_20261221_0905.xlsx');
  const bytes = await files.read(fin.filePath);
  const { cell } = cellsOf(bytes, 'Requisição Interna');
  assert.equal(cell('G5'), 'Arruela lisa');
  assert.equal(cell('T5'), 'Reposição oficina');
  assert.equal(cell('G6'), 'Broca aço rápido');
  assert.equal(cell('T6'), 'Dep. destino: OFICINA', 'aplicação padrão quando vazia');
  assert.equal(archiveInfo(bytes).anchors, 1, 'apenas o logotipo do modelo, sem assinaturas salvas');
  assert.equal((await entry(env, '000043', 'ALMOX CENTRAL')).quantity, 25);
  assert.equal((await repo.getStockEntries(['000043'])).length, 1);

  const sent = await confirmSentPrinted(repo, files, op.id, new Date(2026, 11, 21, 10, 0, 0));
  assert.equal(sent.status, 'sent_printed');
  assert.equal((await entry(env, '000043', 'ALMOX CENTRAL')).quantity, 0);
  assert.equal((await entry(env, '000043', 'OFICINA')).quantity, 25, 'criado no destino com o saldo inteiro');
  assert.equal((await entry(env, '000043', 'OFICINA')).description, 'Arruela lisa');
  assert.equal((await entry(env, '000046', 'ALMOX CENTRAL')).quantity, 0);
  assert.equal((await entry(env, '000046', 'OFICINA')).quantity, 8, 'somado ao existente (2 + 6)');
  assert.deepEqual(
    sent.stockEffect?.changes.map((c) => [c.code, c.warehouseName, c.before, c.after, c.existedBefore]),
    [
      ['000043', 'ALMOX CENTRAL', 25, 0, true],
      ['000043', 'OFICINA', 0, 25, false],
      ['000046', 'ALMOX CENTRAL', 6, 0, true],
      ['000046', 'OFICINA', 2, 8, true],
    ],
  );

  const rev = await cancelOperation(repo, files, op.id, true, new Date(2026, 11, 21, 11, 0, 0));
  assert.equal(rev.operation.status, 'cancelled');
  assert.deepEqual(rev.warnings, []);
  assert.equal((await entry(env, '000043', 'ALMOX CENTRAL')).quantity, 25);
  const arruelaOficina = (await repo.getStockEntries(['000043'])).find((e) => e.warehouseId === env.wh['OFICINA']);
  assert.equal(arruelaOficina, undefined, 'item criado no destino é removido');
  assert.equal((await entry(env, '000046', 'OFICINA')).quantity, 2);
  assert.equal((await entry(env, '000046', 'ALMOX CENTRAL')).quantity, 6);

  // transferência para fora da empresa (sem depósito de destino)
  const parafuso = await entry(env, '000042', 'ALMOX CENTRAL');
  const fora = await makeDraft(
    env,
    'transfer',
    { destinationWarehouse: 'FORA DA EMPRESA', originWarehouse: 'ALMOX CENTRAL', requesterMode: 'site', requesterText: 'Obra Teste', requesterName: 'A', authorizerName: 'B', clerkName: 'C' },
    [stockItem(parafuso, 10)],
  );
  await finalizeOperation(repo, files, fora.id);
  const enviada = await confirmSentPrinted(repo, files, fora.id);
  assert.equal((await repo.getStockEntries(['000042'])).filter((e) => e.quantity > 0).length, 0);
  assert.equal(enviada.stockEffect?.changes.length, 1);
  await cancelOperation(repo, files, fora.id, true);
  assert.equal((await entry(env, '000042', 'ALMOX CENTRAL')).quantity, 10);
});

test('T3/T7/T9 transferência e baixa: cancelar sem reverter e reversão com saldo alterado geram avisos', async () => {
  const env = await setup();
  const { repo, fs: files } = env;
  const parafuso = await entry(env, '000042', 'ALMOX CENTRAL');
  const names: Partial<Operation> = { originWarehouse: 'ALMOX CENTRAL', requesterMode: 'site', requesterText: 'Obra Teste', requesterName: 'A', authorizerName: 'B', clerkName: 'C' };

  const op1 = await makeDraft(env, 'withdrawal', names, [stockItem(parafuso, 4)]);
  await finalizeOperation(repo, files, op1.id);
  await confirmSentPrinted(repo, files, op1.id);
  assert.equal((await entry(env, '000042', 'ALMOX CENTRAL')).quantity, 6);
  const noRevert = await cancelOperation(repo, files, op1.id, false);
  assert.equal(noRevert.operation.status, 'cancelled');
  assert.equal(noRevert.operation.stockApplied, true, 'mantém a baixa no estoque');
  assert.equal((await entry(env, '000042', 'ALMOX CENTRAL')).quantity, 6);

  const op2 = await makeDraft(env, 'withdrawal', names, [stockItem(parafuso, 2)]);
  await finalizeOperation(repo, files, op2.id);
  await confirmSentPrinted(repo, files, op2.id);
  assert.equal((await entry(env, '000042', 'ALMOX CENTRAL')).quantity, 4);
  // outra operação mexe no saldo antes do cancelamento
  const op3 = await makeDraft(env, 'withdrawal', names, [stockItem(parafuso, 1)]);
  await finalizeOperation(repo, files, op3.id);
  await confirmSentPrinted(repo, files, op3.id);
  assert.equal((await entry(env, '000042', 'ALMOX CENTRAL')).quantity, 3);

  const rev = await cancelOperation(repo, files, op2.id, true);
  assert.equal(rev.operation.status, 'cancelled');
  assert.equal(rev.warnings.length, 1);
  assert.match(rev.warnings[0], /saldo mudou depois da operação/);
  assert.equal((await entry(env, '000042', 'ALMOX CENTRAL')).quantity, 6, 'volta ao saldo anterior à op2');

  // cancelar rascunho apenas marca como cancelada
  const rascunho = await makeDraft(env, 'withdrawal', names, [stockItem(parafuso, 1)]);
  const c = await cancelOperation(repo, files, rascunho.id, true);
  assert.equal(c.operation.status, 'cancelled');
  assert.equal(c.operation.stockApplied, false);
});

test('T3/T7/T9 romaneio: gera páginas e assinaturas a partir da Base SAP sem baixar estoque', async () => {
  const env = await setup();
  const { repo, fs: files } = env;
  const items: Partial<OperationItem>[] = Array.from({ length: 32 }, (_, i) => ({
    code: String(200000 + i),
    description: `Material de teste ${i + 1}`,
    quantity: 2,
    unit: 'UN',
    unitPrice: 1.25 + i,
    costCenter: 'CC-1',
    source: 'sap' as const,
    warehouseId: null,
  }));
  const op = await makeDraft(
    env,
    'manifest',
    {
      operationDate: '2026-12-22',
      originWarehouse: 'ALMOX CENTRAL',
      destinationWarehouse: 'OBRA NORTE',
      clerkName: 'Carlos Entregou',
      requesterName: 'Rita Retirou',
    },
    items,
  );
  await saveOperationSignature(repo, files, op.id, 'clerk', SIGNATURE);
  await saveOperationSignature(repo, files, op.id, 'requester', SIGNATURE);
  assert.deepEqual(signerFields(op).map((f) => f.label), ['Entregue por', 'Retirado por']);

  const fin = await finalizeOperation(repo, files, op.id, new Date(2026, 11, 22, 8, 7, 0));
  assert.equal(fin.fileName, 'romaneio_20261222_0807.xlsx');
  assert.equal(fin.pages, 1);
  const bytes = await files.read(fin.filePath);
  const first = cellsOf(bytes, MANIFEST_MAPPING.sheetName);
  assert.deepEqual(first.wb.sheetNames, ['Romaneio', 'Legenda']);
  assert.match(first.cell('A4'), /DEPÓSITO EMISSOR:\s+ALMOX CENTRAL/);
  assert.match(first.cell('C4'), /DEPÓSITO DESTINO:\s+OBRA NORTE/);
  assert.match(first.cell('F4'), /DATA:\s+22\/12\/2026/);
  assert.equal(first.cell('F3'), '1 de 1');
  assert.equal(first.cell('A6'), '1');
  assert.equal(first.cell('B6'), 'Material de teste 1');
  assert.equal(first.cell('C6'), '2');
  assert.equal(first.cell('D6'), 'UN');
  assert.equal(first.cell('E6'), '1.25');
  assert.equal(first.cell('F6'), '2.5');
  assert.equal(first.cell('A35'), '30');
  assert.equal(first.cell('B35'), 'Material de teste 30');
  assert.equal(first.cell('A37'), '32');
  assert.equal(first.cell('B37'), 'Material de teste 32');
  assert.equal(first.cell('B38'), '');
  assert.equal(first.cell('F38'), '1072', 'total único do romaneio');
  assert.match(first.cell('A42'), /ENTREGUE POR:\s+Carlos Entregou/);
  assert.match(first.cell('A44'), /RETIRADOR POR:\s+Rita Retirou/);
  assert.equal(first.cell('E43'), '22/12/2026');

  const info = archiveInfo(bytes);
  assert.equal(info.media.length, 2, 'duas imagens de assinatura na página única');
  assert.equal(info.anchors, 2, 'duas assinaturas na página única');
  assert.ok(await files.exists(docBackupPath(fin.fileName)));

  // confirmar romaneio não mexe no estoque nem cria backup de estoque
  const before = await repo.getStockSnapshot();
  const sent = await confirmSentPrinted(repo, files, op.id, new Date(2026, 11, 22, 9, 0, 0));
  assert.equal(sent.status, 'sent_printed');
  assert.equal(sent.stockApplied, true);
  assert.equal(sent.stockEffect, null);
  assert.deepEqual(await repo.getStockSnapshot(), before);
  assert.equal((await repo.listBackups()).length, 0);

  const rev = await cancelOperation(repo, files, op.id, true);
  assert.equal(rev.operation.status, 'cancelled');
  assert.deepEqual(rev.warnings, []);
  assert.deepEqual(await repo.getStockSnapshot(), before);
  assert.equal((await entry(env, '000042', 'ALMOX CENTRAL')).quantity, 10);
});

test('T3 romaneio valida preço, campos e limites de itens', async () => {
  const env = await setup();
  const { repo, fs: files } = env;
  const base = { originWarehouse: 'ALMOX CENTRAL', destinationWarehouse: 'OBRA NORTE', clerkName: 'Carlos', requesterName: 'Rita' };
  const semPreco = await makeDraft(env, 'manifest', base, [
    { code: '1', description: 'Item sem preço', quantity: 2, unit: 'UN', source: 'sap' },
  ]);
  await assert.rejects(
    () => finalizeOperation(repo, files, semPreco.id),
    isValidation((e) => e.errors.some((m) => m.includes('preço unitário'))),
  );
  const semDestino = await makeDraft(env, 'manifest', { ...base, destinationWarehouse: '' }, [
    { code: '1', description: 'Item', quantity: 2, unit: 'UN', unitPrice: 2, source: 'sap' },
  ]);
  await assert.rejects(
    () => finalizeOperation(repo, files, semDestino.id),
    isValidation((e) => e.errors.some((m) => m.includes('depósito destino')) && e.errors.some((m) => m.includes('Informe o depósito emissor')) === false),
  );
  const semNome = await makeDraft(env, 'manifest', { ...base, requesterName: '' }, [
    { code: '1', description: 'Item', quantity: 2, unit: 'UN', unitPrice: 2, source: 'sap' },
  ]);
  await assert.rejects(
    () => finalizeOperation(repo, files, semNome.id),
    isValidation((e) => e.errors.some((m) => m.includes('Retirado por'))),
  );
  const duplicado = await makeDraft(env, 'manifest', base, [
    { code: '1', description: 'Item', quantity: 2, unit: 'UN', unitPrice: 2, source: 'sap' },
    { code: '1', description: 'Item de novo', quantity: 1, unit: 'UN', unitPrice: 3, source: 'sap' },
  ]);
  await assert.rejects(
    () => finalizeOperation(repo, files, duplicado.id),
    isValidation((e) => e.errors.some((m) => m.includes('repetido'))),
  );
});

test('T3 assinaturas: remover e arquivo ausente não quebra a geração; backups limitados a 20', async () => {
  const env = await setup();
  const { repo, fs: files } = env;
  const parafuso = await entry(env, '000042', 'ALMOX CENTRAL');
  const names = { originWarehouse: 'ALMOX CENTRAL', requesterName: 'Ana', authorizerName: 'Bruno', clerkName: 'Carla' };

  // arquivo de assinatura apagado do disco é ignorado
  const op = await makeDraft(env, 'withdrawal', names, [stockItem(parafuso, 1)]);
  await saveOperationSignature(repo, files, op.id, 'requester', SIGNATURE);
  await files.remove(`signatures/op_${op.id}_requester.png`);
  const fin = await finalizeOperation(repo, files, op.id);
  assert.equal(archiveInfo(await files.read(fin.filePath)).anchors, 1, 'apenas o logotipo, sem assinatura');

  // remover assinatura salva
  const op2 = await makeDraft(env, 'withdrawal', names, [stockItem(parafuso, 1)]);
  await saveOperationSignature(repo, files, op2.id, 'clerk', SIGNATURE);
  await removeOperationSignature(repo, files, op2.id, 'clerk');
  const op2b = (await repo.getOperation(op2.id))!;
  assert.equal(op2b.signatures.clerk, undefined);
  assert.equal(await files.exists(`signatures/op_${op2.id}_clerk.png`), false);

  // limite de backups (20) apaga arquivos e linhas mais antigas
  const now = new Date(2026, 0, 1, 0, 0, 0);
  const paths: string[] = [];
  for (let i = 0; i < 23; i++) {
    paths.push(await backupStock(repo, files, `teste_${i}`, null, new Date(now.getTime() + i * 1000)));
  }
  const backups = await repo.listBackups();
  assert.equal(backups.length, 20);
  for (const old of paths.slice(0, 3)) {
    assert.equal(await files.exists(old), false, `backup antigo removido: ${old}`);
  }
  for (const p of paths.slice(3)) {
    assert.equal(await files.exists(p), true, `backup recente mantido: ${p}`);
  }
  assert.equal(backups[0].filePath, paths[22]);
});


function miniStockWorkbook(): Uint8Array {
  const rows = [
    ['Item', 'Descricao', 'Grupo', 'Un', 'Depósito', 'Filial', 'Empresa', 'CNPJ', 'CodFamilia', 'Familia', 'EmEstoque', 'Confirmado', 'Pedido', 'Medio', 'ValorTotal'],
    ['000042', 'Parafuso sextavado', '', 'UN', 'ALMOX CENTRAL', '', '', '', '', '', '10', '', '', '', ''],
    ['000043', 'Arruela lisa', '', 'UN', 'OFICINA', '', '', '', '', '', '25', '', '', '', ''],
    ['000050', 'Material externo', '', 'UN', 'OUTRO', '', '', '', '', '', '7', '', '', '', ''],
  ];
  const cell = (v: string, r: number, c: number) => {
    const col = colToIndex(String.fromCharCode(65 + c));
    const ref = `${String.fromCharCode(65 + c)}${r}`;
    return `<c r="${ref}" t="inlineStr"><is><t>${v.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</t></is></c>`;
  };
  const sheet = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><dimension ref="A1:O${rows.length}"/><sheetData>${rows
    .map((row, i) => `<row r="${i + 1}">${row.map((v, c) => cell(v, i + 1, c)).join('')}</row>`)
    .join('')}</sheetData></worksheet>`;
  const files: Record<string, Uint8Array> = {
    '[Content_Types].xml': strToU8(
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>',
    ),
    '_rels/.rels': strToU8(
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>',
    ),
    'xl/workbook.xml': strToU8(
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="ESTOQUE" sheetId="1" r:id="rId1"/></sheets></workbook>',
    ),
    'xl/_rels/workbook.xml.rels': strToU8(
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>',
    ),
    'xl/worksheets/sheet1.xml': strToU8(sheet),
  };
  return zipSync(files);
}

test('Fase 1.1: depósitos sob responsabilidade, centros de custo e excluir rascunho', async () => {
  const env = await setup();
  const { repo, fs: files } = env;
  await repo.setWarehouseManaged(env.wh['OFICINA'], false);
  const managed = await repo.listWarehouses(true, true);
  assert.deepEqual(managed.map((w) => w.name), ['ALMOX CENTRAL']);
  assert.equal((await repo.searchStock('000044')).length, 0, 'depósito não gerenciado fora da busca');
  assert.equal((await repo.searchStock('000046')).length, 1, 'apenas a origem gerenciada');
  assert.equal(await repo.countStockItems(), 3);
  assert.equal(await repo.countStockItems(false), 5);

  const cc = await repo.addCostCenter('Obra Norte');
  assert.equal(cc.name, 'Obra Norte');
  await assert.rejects(() => repo.addCostCenter('obra norte'), /Já existe/);
  assert.deepEqual((await repo.listCostCenters()).map((c) => c.name), ['Obra Norte']);

  const parafuso = await entry(env, '000042', 'ALMOX CENTRAL');
  const draft = await makeDraft(env, 'withdrawal', { originWarehouse: 'ALMOX CENTRAL' }, [stockItem(parafuso, 1)]);
  assert.equal(await repo.deleteDraftOperation(draft.id), true);
  assert.equal(await repo.getOperation(draft.id), null);
  assert.equal(await repo.deleteDraftOperation(draft.id), false);

  const draft2 = await makeDraft(env, 'withdrawal', { originWarehouse: 'ALMOX CENTRAL', requesterMode: 'site', requesterText: 'Obra Norte', requesterName: 'Obra Norte', clerkName: 'Carla' }, [stockItem(parafuso, 1)]);
  await finalizeOperation(repo, files, draft2.id);
  await assert.rejects(() => repo.deleteDraftOperation(draft2.id), /rascunho/);
});

test('Fase 1.1: transferência parcial, destino opcional, avisos e modos do solicitante', async () => {
  const env = await setup();
  const { repo, fs: files } = env;
  const arruela = await entry(env, '000043', 'ALMOX CENTRAL');
  const parcial = await makeDraft(
    env,
    'transfer',
    { originWarehouse: 'ALMOX CENTRAL', destinationWarehouse: 'OFICINA', requesterMode: 'cost_center', requesterText: 'Obra Norte', clerkName: 'Carla' },
    [stockItem(arruela, 4, { costCenter: 'Obra Norte' })],
  );
  const fin = await finalizeOperation(repo, files, parcial.id, new Date(2026, 11, 21, 9, 5, 0));
  const { cell } = cellsOf(await files.read(fin.filePath), 'Requisição Interna');
  assert.match(cell('A21'), /Obra Norte/);
  assert.match(cell('A22'), /Nome legível:\s+Obra Norte/);
  assert.equal((await entry(env, '000043', 'ALMOX CENTRAL')).quantity, 25, 'finalizar não mexe no estoque');
  await confirmSentPrinted(repo, files, parcial.id, new Date(2026, 11, 21, 10, 0, 0));
  assert.equal((await entry(env, '000043', 'ALMOX CENTRAL')).quantity, 21);
  assert.equal((await entry(env, '000043', 'OFICINA')).quantity, 4);
  await cancelOperation(repo, files, parcial.id, true, new Date(2026, 11, 21, 11, 0, 0));
  assert.equal((await entry(env, '000043', 'ALMOX CENTRAL')).quantity, 25);
  assert.equal((await repo.getStockEntries(['000043'])).find((e) => e.warehouseId === env.wh['OFICINA']), undefined);

  const fora = await makeDraft(
    env,
    'transfer',
    { originWarehouse: 'ALMOX CENTRAL', requesterMode: 'site', requesterText: 'Ana', requesterName: 'Ana', clerkName: 'Carla' },
    [stockItem(arruela, 5, { costCenter: 'Obra X' })],
  );
  const val = await makeDraft(
    env,
    'transfer',
    { originWarehouse: 'ALMOX CENTRAL', requesterMode: 'signature' },
    [stockItem(arruela, 1)],
  );
  assert.deepEqual(val.requesterMode, 'signature');
  await assert.rejects(
    () => finalizeOperation(repo, files, val.id),
    isValidation((e) => e.errors.some((m) => m.includes('centro de custo/obra ou o depósito destino'))),
  );
  assert.deepEqual(operationWarnings(fora), []);
  await finalizeOperation(repo, files, fora.id);
  const sentFora = await confirmSentPrinted(repo, files, fora.id);
  assert.equal((await entry(env, '000043', 'ALMOX CENTRAL')).quantity, 20);
  assert.equal(sentFora.stockEffect?.changes.length, 1, 'sem destino não credita outro depósito');
  await cancelOperation(repo, files, fora.id, true);
  assert.equal((await entry(env, '000043', 'ALMOX CENTRAL')).quantity, 25);
});

test('Fase 1.1: exporta estoque atualizado com linhas novas e preserva não gerenciados', async () => {
  const env = await setup();
  const { repo, fs: files } = env;
  const ORIG = miniStockWorkbook();
  const mapping = { sheetName: 'ESTOQUE', headerRow: 1, code: 0, description: 1, unit: 3, warehouse: 4, quantity: 10 };
  const imported = extractStockRows(parseWorkbook(ORIG).sheets['ESTOQUE'].rows, mapping);
  await files.write('imports/estoque_original.xlsx', ORIG);
  await repo.replaceStock(imported.rows, {
    fileName: 'ESTOQUE.xlsx',
    mappingJson: JSON.stringify(mapping),
    originalFilePath: 'imports/estoque_original.xlsx',
    managedNames: ['ALMOX CENTRAL', 'OFICINA'],
  });
  const arruela = await entry(env, '000042', 'ALMOX CENTRAL');
  const op = await makeDraft(
    env,
    'transfer',
    { originWarehouse: 'ALMOX CENTRAL', destinationWarehouse: 'OFICINA', requesterMode: 'site', requesterText: 'Ana', requesterName: 'Ana', clerkName: 'Carla' },
    [stockItem(arruela, 4)],
  );
  await finalizeOperation(repo, files, op.id);
  await confirmSentPrinted(repo, files, op.id);

  const exp = await generateStockExport(repo, files, new Date(2026, 11, 21, 12, 30));
  assert.equal(exp.fileName, 'estoque_atualizado_20261221_1230.xlsx');
  assert.equal(exp.filePath, `backups/estoque/${exp.fileName}`);
  assert.ok(await files.exists(exp.filePath));
  const out = cellsOf(exp.bytes, 'ESTOQUE');
  assert.equal(out.wb.sheetNames.length, 1);
  assert.equal(out.cell('A2'), '000042');
  assert.equal(out.cell('K2'), '6', 'quantidade atualizada na linha original');
  assert.equal(out.cell('K3'), '25');
  assert.equal(out.cell('K4'), '7', 'depósito não gerenciado permanece intacto');
  assert.equal(out.cell('A5'), '000042', 'nova linha para o item criado no destino');
  assert.equal(out.cell('B5'), 'Parafuso sextavado');
  assert.equal(out.cell('E5'), 'OFICINA');
  assert.equal(out.cell('K5'), '4');
});
