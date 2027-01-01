import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { unzipSync, zipSync, strFromU8, strToU8 } from 'fflate';
import { createNodeDb } from './helpers/nodeDb';
import { createMemoryFileStore } from './helpers/memoryStore';
import { migrate, SCHEMA_VERSION } from '../src/db/schema';
import { Repo } from '../src/db/repo';
import { parseWorkbook } from '../src/core/xlsx/reader';
import { analyzeTemplate, fillTemplate, sampleContext } from '../src/core/xlsx/labels';
import { MANIFEST_MAPPING, REQUISITION_MAPPING } from '../src/core/xlsx/templates';
import { TEMPLATE_FILES } from '../src/services/fileStore';
import { createOperationWithDefaults, finalizeOperation, saveOperationSignature, ValidationError } from '../src/services/operations';
import { filterHistoryByNumber, sortHistoryOps } from '../src/core/history';
import { groupStockConsult } from '../src/core/consult';
import {
  deriveDocumentLayout,
  documentNumberYear,
  formatDocumentNumber,
  templateKindForType,
} from '../src/core/documentLayout';
import type { Operation, OperationItem, SearchResult, StockEntry, TemplateLabels, Warehouse } from '../src/core/types';

const ROOT = path.resolve(__dirname, '..');
const LABEL_REQ = new Uint8Array(fs.readFileSync(path.join(ROOT, 'assets/modelos/requisicao_interna_etiquetas.xlsx')));
const LABEL_MAN = new Uint8Array(fs.readFileSync(path.join(ROOT, 'assets/modelos/romaneio_fora_de_estoque_etiquetas.xlsx')));
const SIGNATURE = new Uint8Array(fs.readFileSync(path.join(ROOT, 'tests/fixtures/signature.png')));

function labelsOf(overrides: Partial<TemplateLabels>): TemplateLabels {
  return {
    recognized: [],
    unknown: [],
    itemTags: [],
    hasItemTags: false,
    signatureWarnings: [],
    headerTags: [],
    signatureSlots: [],
    ...overrides,
  };
}

test('V1 layout: colunas seguem as etiquetas de item do modelo, na ordem do modelo', () => {
  const layout = deriveDocumentLayout(
    labelsOf({
      recognized: ['data', 'codigo', 'descricao', 'qtd', 'und', 'centro_custo', 'aplicacao'],
      itemTags: ['codigo', 'descricao', 'qtd', 'und', 'centro_custo', 'aplicacao'],
      hasItemTags: true,
    }),
    'withdrawal',
  );
  assert.deepEqual(
    layout.columns.map((c) => c.key),
    ['code', 'description', 'quantity', 'unit', 'costCenter', 'application'],
  );
  assert.deepEqual(
    layout.columns.map((c) => c.label),
    ['Código', 'Descrição', 'Qtd', 'Und', 'Centro de custo', 'Aplicação'],
  );
  assert.deepEqual(layout.header.map((h) => h.key), ['date']);
  assert.deepEqual(layout.footer, []);
  assert.equal(layout.hasTotal, false);
  assert.equal(layout.fromLabels, true);
  assert.equal(layout.kind, 'requisition');
});

test('V1 layout: campos do cabeçalho e rodapé vêm das etiquetas', () => {
  const layout = deriveDocumentLayout(
    labelsOf({
      recognized: [
        'data',
        'deposito_origem',
        'deposito_destino',
        'total',
        'qtd',
        'descricao',
        'entregue_por',
        'retirador',
        'entregue_por_nome',
      ],
      itemTags: ['descricao', 'qtd'],
      hasItemTags: true,
    }),
    'manifest',
  );
  assert.deepEqual(layout.header.map((h) => h.tag), ['data', 'deposito_origem', 'deposito_destino']);
  assert.deepEqual(
    layout.footer.map((f) => [f.key, f.tag, f.nameTag]),
    [
      ['deliveredBy', 'entregue_por', 'entregue_por_nome'],
      ['receivedBy', 'retirador', null],
    ],
  );
  assert.equal(layout.hasTotal, true);
});

test('V1 layout: destino nunca aparece em baixa; transferência tem destino', () => {
  const labels = labelsOf({
    recognized: ['data', 'deposito_origem', 'deposito_destino', 'solicitante', 'solicitante_nome', 'centro_custo'],
    itemTags: ['descricao', 'qtd', 'centro_custo'],
    hasItemTags: true,
  });
  const withdrawal = deriveDocumentLayout(labels, 'withdrawal');
  assert.deepEqual(withdrawal.header.map((h) => h.key), ['date', 'origin']);
  const transfer = deriveDocumentLayout(labels, 'transfer');
  assert.deepEqual(transfer.header.map((h) => h.key), ['date', 'origin', 'destination']);
  assert.deepEqual(
    transfer.footer.map((f) => [f.tag, f.nameTag]),
    [['solicitante', 'solicitante_nome']],
  );
});

test('V1 layout: sem etiquetas, usa o modelo padrão do tipo', () => {
  const req = deriveDocumentLayout(null, 'withdrawal');
  assert.deepEqual(req.columns.map((c) => c.tag), ['item', 'codigo', 'descricao', 'qtd', 'und', 'centro_custo', 'aplicacao']);
  assert.deepEqual(req.header.map((h) => h.key), ['date', 'origin']);
  assert.deepEqual(req.footer.map((f) => f.key), ['requester', 'authorizer', 'clerk']);
  assert.equal(req.fromLabels, false);
  assert.equal(req.hasTotal, false);

  const tr = deriveDocumentLayout(null, 'transfer');
  assert.deepEqual(tr.header.map((h) => h.key), ['date', 'origin', 'destination']);
  assert.deepEqual(tr.footer.map((f) => f.key), ['requester', 'authorizer', 'clerk']);

  const man = deriveDocumentLayout(null, 'manifest');
  assert.deepEqual(man.columns.map((c) => c.tag), ['item', 'descricao', 'qtd', 'und', 'preco_unit', 'preco_total']);
  assert.deepEqual(man.header.map((h) => h.key), ['date', 'origin', 'destination']);
  assert.deepEqual(man.footer.map((f) => f.key), ['deliveredBy', 'receivedBy']);
  assert.equal(man.hasTotal, true);
  assert.equal(man.kind, 'manifest');
});

test('V1 layout: usa o modelo embutido real de requisição', () => {
  const labels = analyzeTemplate(LABEL_REQ);
  const layout = deriveDocumentLayout(labels, 'withdrawal');
  assert.equal(layout.fromLabels, true);
  assert.deepEqual(
    layout.columns.map((c) => c.key),
    ['quantity', 'unit', 'code', 'description', 'costCenter', 'application'],
  );
  assert.deepEqual(layout.header.map((h) => h.key), ['date', 'origin']);
  assert.deepEqual(layout.footer.map((f) => f.key), ['requester', 'authorizer', 'clerk']);
  assert.deepEqual(layout.footer.map((f) => f.label), ['Solicitante', 'Autorizada por', 'Almoxarife']);
  assert.equal(layout.footer.every((f) => f.nameTag !== null), true);
  assert.equal(layout.hasTotal, false);
  assert.ok(labels.recognized.includes('numero_documento'));
  const transfer = deriveDocumentLayout(labels, 'transfer');
  assert.deepEqual(transfer.header.map((h) => h.key), ['date', 'origin', 'destination']);
});

test('V1 layout: usa o modelo embutido real de romaneio', () => {
  const labels = analyzeTemplate(LABEL_MAN);
  const layout = deriveDocumentLayout(labels, 'manifest');
  assert.equal(layout.fromLabels, true);
  assert.deepEqual(
    layout.columns.map((c) => c.key),
    ['item', 'description', 'quantity', 'unit', 'unitPrice', 'lineTotal'],
  );
  assert.deepEqual(layout.header.map((h) => h.key), ['date', 'origin', 'destination']);
  assert.deepEqual(layout.footer.map((f) => f.key), ['deliveredBy', 'receivedBy']);
  assert.deepEqual(layout.footer.map((f) => f.nameTag), ['entregue_por_nome', 'retirador_nome']);
  assert.equal(layout.hasTotal, true);
  assert.ok(labels.recognized.includes('numero_documento'));
});

test('V1 templateKindForType', () => {
  assert.equal(templateKindForType('withdrawal'), 'requisition');
  assert.equal(templateKindForType('transfer'), 'requisition');
  assert.equal(templateKindForType('manifest'), 'manifest');
});

test('V1 numeração: prefixo por tipo, ano e seis dígitos', () => {
  assert.equal(formatDocumentNumber('withdrawal', 2026, 1), 'BX-2026-000001');
  assert.equal(formatDocumentNumber('transfer', 2026, 123), 'TR-2026-000123');
  assert.equal(formatDocumentNumber('manifest', 2027, 99), 'RM-2027-000099');
  assert.equal(documentNumberYear('2026-12-31'), 2026);
  assert.equal(documentNumberYear('', new Date(2027, 0, 2)), 2027);
});

test('V1 migração v5: document_number e doc_sequence, dados antigos preservados', async () => {
  const db = createNodeDb();
  await migrate(db);
  assert.equal(SCHEMA_VERSION, 5);
  const repo = new Repo(db);
  const id = await repo.createOperation('withdrawal', '2026-12-31');
  const op = await repo.getOperation(id);
  assert.equal(op?.documentNumber, null);
  assert.equal(await repo.allocateDocumentNumber('withdrawal', 2026), 1);
  assert.equal(await repo.allocateDocumentNumber('withdrawal', 2026), 2);
  assert.equal(await repo.allocateDocumentNumber('transfer', 2026), 1);
  assert.equal(await repo.allocateDocumentNumber('withdrawal', 2027), 1);
  await repo.updateOperationFields(id, { documentNumber: 'BX-2026-000002' });
  assert.equal((await repo.getOperation(id))?.documentNumber, 'BX-2026-000002');
  const found = await repo.listOperations({ documentNumber: 'bx-2026-0000' });
  assert.deepEqual(found.map((o) => o.id), [id]);
  const none = await repo.listOperations({ documentNumber: 'TR-2026' });
  assert.deepEqual(none.map((o) => o.id), []);
});

test('V1 banco antigo (v4) ganha document_number sem perder operações', async () => {
  const db = createNodeDb();
  // aplica só até a v4, cria dados, depois roda a migração completa
  await db.exec('PRAGMA foreign_keys = ON;');
  const all = (await import('../src/db/schema')).MIGRATIONS;
  for (const m of all.filter((x) => x.version <= 4)) {
    await db.exec(m.sql);
    await db.exec(`PRAGMA user_version = ${m.version}`);
  }
  await db.run("INSERT INTO operation (type, status, operation_date, created_at, updated_at) VALUES ('withdrawal', 'draft', '2026-12-01', 'x', 'x')");
  await migrate(db);
  const repo = new Repo(db);
  const ops = await repo.listOperations();
  assert.equal(ops.length, 1);
  assert.equal(ops[0].documentNumber, null);
});

async function setup() {
  const db = createNodeDb();
  await migrate(db);
  const repo = new Repo(db);
  const files = createMemoryFileStore();
  await repo.replaceStock(
    [
      { code: '000042', description: 'Parafuso sextavado', quantity: 10, unit: 'UN', warehouseName: 'ALMOX CENTRAL' },
      { code: '000043', description: 'Arruela lisa', quantity: 25, unit: 'UN', warehouseName: 'ALMOX CENTRAL' },
    ],
    { fileName: 'estoque.xlsx', mappingJson: '{}' },
  );
  await repo.replaceSap([{ code: '000099', description: 'Item SAP', unitPrice: 2, unit: 'UN' }], { fileName: 'sap.xlsx', mappingJson: '{}' });
  const whs = await repo.listWarehouses(false);
  const wh: Record<string, number> = {};
  for (const w of whs) wh[w.name] = w.id;
  return { repo, files, wh };
}

function item(entry: { code: string; description: string; unit: string; warehouseId: number }, quantity: number): OperationItem {
  return {
    position: 1,
    code: entry.code,
    description: entry.description,
    quantity,
    unit: entry.unit,
    costCenter: 'CC-1',
    application: 'Manutenção',
    unitPrice: null,
    source: 'stock',
    warehouseId: entry.warehouseId,
  };
}

async function makeDraft(env: Awaited<ReturnType<typeof setup>>, patch: Partial<Operation>, items: OperationItem[]): Promise<Operation> {
  const id = await env.repo.createOperation('withdrawal', patch.operationDate ?? '2026-12-31');
  const op = (await env.repo.getOperation(id))!;
  Object.assign(op, patch);
  op.items = items.map((it, i) => ({ ...it, position: i + 1 }));
  await env.repo.saveDraft(op);
  return (await env.repo.getOperation(id))!;
}

test('V1 finalizar atribui o próximo número por tipo e ano e o histórico acha pelo número', async () => {
  const env = await setup();
  const { repo, files, wh } = env;
  await repo.upsertTemplate('requisition', TEMPLATE_FILES.requisition, JSON.stringify(REQUISITION_MAPPING));
  await repo.upsertTemplate('manifest', TEMPLATE_FILES.manifest, JSON.stringify(MANIFEST_MAPPING));
  await files.write(TEMPLATE_FILES.requisition, new Uint8Array(fs.readFileSync(path.join(ROOT, 'assets/modelos/requisicao_interna.xlsx'))));
  await files.write(TEMPLATE_FILES.manifest, new Uint8Array(fs.readFileSync(path.join(ROOT, 'assets/modelos/romaneio_fora_de_estoque_FOR-ALM-012.xlsx'))));

  const entries = await repo.getStockEntries(['000042', '000043']);
  const e42 = entries.find((e) => e.code === '000042' && e.warehouseId === wh['ALMOX CENTRAL'])!;
  const e43 = entries.find((e) => e.code === '000043' && e.warehouseId === wh['ALMOX CENTRAL'])!;

  const op1 = await makeDraft(
    env,
    { originWarehouse: 'ALMOX CENTRAL', requesterName: 'Ana', authorizerName: 'Bruno', clerkName: 'Carla' },
    [item(e42, 2)],
  );
  await saveOperationSignature(repo, files, op1.id, 'requester', SIGNATURE);
  await saveOperationSignature(repo, files, op1.id, 'authorizer', SIGNATURE);
  await saveOperationSignature(repo, files, op1.id, 'clerk', SIGNATURE);
  const fin1 = await finalizeOperation(repo, files, op1.id, new Date(2026, 11, 31, 10, 0, 0));
  assert.equal(fin1.operation.documentNumber, 'BX-2026-000001');

  const op2 = await makeDraft(
    env,
    { operationDate: '2026-12-15', originWarehouse: 'ALMOX CENTRAL', requesterName: 'Ana', authorizerName: 'Bruno', clerkName: 'Carla' },
    [item(e43, 1)],
  );
  await saveOperationSignature(repo, files, op2.id, 'requester', SIGNATURE);
  await saveOperationSignature(repo, files, op2.id, 'authorizer', SIGNATURE);
  await saveOperationSignature(repo, files, op2.id, 'clerk', SIGNATURE);
  const fin2 = await finalizeOperation(repo, files, op2.id, new Date(2026, 11, 31, 10, 5, 0));
  assert.equal(fin2.operation.documentNumber, 'BX-2026-000002');

  // rascunho não tem número
  const draft = await makeDraft(
    env,
    { operationDate: '2026-12-31', originWarehouse: 'ALMOX CENTRAL', requesterName: 'Ana', authorizerName: 'Bruno', clerkName: 'Carla' },
    [item(e42, 1)],
  );
  assert.equal(draft.documentNumber, null);

  const byNumber = await repo.listOperations({ documentNumber: 'BX-2026-000002' });
  assert.deepEqual(byNumber.map((o) => o.id), [op2.id]);

  // ano novo recomeça em 1
  assert.equal(await repo.allocateDocumentNumber('withdrawal', 2027), 1);

  // finalizar de novo é recusado e não consome número
  await assert.rejects(() => finalizeOperation(repo, files, op1.id), /rascunho/);
  assert.equal(await repo.allocateDocumentNumber('withdrawal', 2026), 3);
});

test('V9 fillTemplate preenche {numero_documento} e nomes do romaneio', () => {
  const files = unzipSync(LABEL_REQ) as Record<string, Uint8Array>;
  const dec = new TextDecoder();
  const enc = new TextEncoder();
  const sheetPath = Object.keys(files).find((n) => /^xl\/worksheets\/sheet1\.xml$/.test(n))!;
  let xml = dec.decode(files[sheetPath]);
  assert.ok(xml.includes('{data}'));
  xml = xml.replace('{data}', '{numero_documento}');
  files[sheetPath] = enc.encode(xml);
  const patched = zipSync(files);

  const labels = analyzeTemplate(patched);
  assert.ok(labels.recognized.includes('numero_documento'));

  const ctx = {
    ...sampleContext('withdrawal'),
    documentNumber: 'BX-2026-000123',
    clerkName: 'Carla Almoxarife',
    authorizerName: 'Bruno Autoriza',
  };
  const out = fillTemplate(patched, ctx);
  const wb = parseWorkbook(out);
  const sheet = wb.sheets[wb.sheetNames[0]];
  assert.ok(sheet);
  const all = sheet.rows.flatMap((r) => Object.values(r.cells)).join('\n');
  assert.ok(all.includes('BX-2026-000123'));

  // romaneio embutido: etiquetas de nome e número reconhecidas e preenchidas
  const manLabels = analyzeTemplate(LABEL_MAN);
  assert.ok(manLabels.recognized.includes('retirador_nome'));
  assert.ok(manLabels.recognized.includes('entregue_por_nome'));
  assert.ok(manLabels.recognized.includes('numero_documento'));
  const layout = deriveDocumentLayout(manLabels, 'manifest');
  assert.deepEqual(
    layout.footer.map((f) => f.nameTag),
    ['entregue_por_nome', 'retirador_nome'],
  );
  const manOut = fillTemplate(LABEL_MAN, {
    ...sampleContext('manifest'),
    documentNumber: 'RM-2026-000007',
    requesterName: 'Retira Nome',
    clerkName: 'Entrega Nome',
  });
  const manWb = parseWorkbook(manOut);
  const manSheetOut = manWb.sheets[manWb.sheetNames[0]];
  const manAll = manSheetOut.rows.flatMap((r) => Object.values(r.cells)).join('\n');
  assert.ok(manAll.includes('Retira Nome'));
  assert.ok(manAll.includes('Entrega Nome'));
  assert.ok(manAll.includes('RM-2026-000007'));
});

function cellOfText(bytes: Uint8Array, needle: string): boolean {
  const wb = parseWorkbook(bytes);
  for (const name of wb.sheetNames) {
    const s = wb.sheets[name];
    for (const r of s.rows) if (Object.values(r.cells).some((c) => c.includes(needle))) return true;
  }
  return false;
}

test('V1 finalize com modelo de etiquetas grava {numero_documento} no arquivo', async () => {
  const env = await setup();
  const { repo, files, wh } = env;
  const filesMap = unzipSync(LABEL_REQ) as Record<string, Uint8Array>;
  const dec = new TextDecoder();
  const sheetPath = Object.keys(filesMap).find((n) => /^xl\/worksheets\/sheet1\.xml$/.test(n))!;
  filesMap[sheetPath] = new TextEncoder().encode(dec.decode(filesMap[sheetPath]).replace('{data}', '{numero_documento}'));
  const patched = zipSync(filesMap);
  await files.write('templates/requisicao_etiquetas.xlsx', patched);
  await repo.upsertTemplate('requisition', 'templates/requisicao_etiquetas.xlsx', '{}');

  const entries = await repo.getStockEntries(['000042']);
  const e42 = entries.find((e) => e.code === '000042' && e.warehouseId === wh['ALMOX CENTRAL'])!;
  const op = await makeDraft(
    env,
    { originWarehouse: 'ALMOX CENTRAL', requesterName: 'Ana', authorizerName: 'Bruno', clerkName: 'Carla' },
    [item(e42, 2)],
  );
  await saveOperationSignature(repo, files, op.id, 'requester', SIGNATURE);
  await saveOperationSignature(repo, files, op.id, 'authorizer', SIGNATURE);
  await saveOperationSignature(repo, files, op.id, 'clerk', SIGNATURE);
  const fin = await finalizeOperation(repo, files, op.id, new Date(2026, 11, 31, 11, 0, 0));
  assert.equal(fin.operation.documentNumber, 'BX-2026-000001');
  const bytes = await files.read(fin.filePath);
  assert.equal(cellOfText(bytes, 'BX-2026-000001'), true);
});

test('V1 ValidationError continua sem consumir número', async () => {
  const env = await setup();
  const { repo, files } = env;
  await repo.upsertTemplate('requisition', 'templates/nao_existe.xlsx', '{}');
  const id = await repo.createOperation('withdrawal', '2026-12-31');
  await assert.rejects(
    () => finalizeOperation(repo, files, id),
    (e: unknown) => e instanceof ValidationError || e instanceof Error,
  );
  assert.equal(await repo.allocateDocumentNumber('withdrawal', 2026), 1);
});

import { checkDocument } from '../src/core/documentChecks';

test('V3 semáforo por linha: verde, amarelo e vermelho', () => {
  const base: Operation = {
    id: 1,
    type: 'withdrawal',
    status: 'draft',
    operationDate: '2026-12-31',
    originWarehouse: 'ALMOX CENTRAL',
    originScope: 'all',
    destinationWarehouse: '',
    requesterName: 'Ana',
    authorizerName: 'Bruno',
    clerkName: 'Carla',
    requesterMode: 'signature',
    requesterText: '',
    requesterSignature: 'sig.png',
    signatures: { requester: 'sig.png' },
    headerSnapshotJson: '',
    documentNumber: null,
    generatedFilePath: null,
    stockApplied: false,
    stockEffect: null,
    createdAt: 'x',
    updatedAt: 'x',
    finalizedAt: null,
    sentAt: null,
    items: [],
  };
  const stock = [
    { code: 'A1', description: 'Parafuso', quantity: 10, unit: 'UN', warehouseId: 1, warehouseName: 'ALMOX CENTRAL', descriptionNorm: '', source: 'stock' as const },
  ] as unknown as StockEntry[];
  const item = (patch: Partial<OperationItem>): OperationItem => ({
    position: 1,
    code: 'A1',
    description: 'Parafuso',
    quantity: 2,
    unit: 'UN',
    costCenter: 'CC',
    application: '',
    unitPrice: null,
    source: 'stock',
    warehouseId: 1,
    ...patch,
  });

  const ok = checkDocument({ ...base, items: [item({})] }, stock);
  assert.equal(ok.rows[0].signal, 'ok');
  assert.equal(ok.errors, 0);

  const full = checkDocument({ ...base, items: [item({ quantity: 10 })] }, stock);
  assert.equal(full.rows[0].signal, 'warn');
  assert.ok(full.rows[0].issues.some((i) => i.message.includes('saldo inteiro')));

  const sapManifest = checkDocument(
    {
      ...base,
      type: 'manifest',
      destinationWarehouse: 'DESTINO',
      items: [item({ code: 'S1', description: 'Item SAP', quantity: 1, unitPrice: 5, source: 'sap', warehouseId: null })],
    },
    null,
  );
  assert.equal(sapManifest.rows[0].signal, 'warn');
  assert.ok(sapManifest.rows[0].issues.some((i) => i.message.includes('Base SAP')));

  const over = checkDocument({ ...base, items: [item({ quantity: 11 })] }, stock);
  assert.equal(over.rows[0].signal, 'error');
  assert.ok(over.rows[0].issues.some((i) => i.message.includes('maior que o saldo')));

  const zero = checkDocument({ ...base, items: [item({ quantity: 0 })] }, stock);
  assert.equal(zero.rows[0].signal, 'error');

  const otherOrigin = checkDocument({ ...base, originScope: '2', items: [item({ warehouseId: 1 })] } as Operation, stock, [
    { id: 1, name: 'ALMOX CENTRAL', active: true, managed: true } as Warehouse,
    { id: 2, name: 'OFICINA', active: true, managed: true } as Warehouse,
  ]);
  assert.equal(otherOrigin.rows[0].signal, 'warn');
  assert.ok(otherOrigin.rows[0].issues.some((i) => i.message.includes('outro depósito')));

  // transferência sem centro de custo e sem destino: linha vermelha, um único erro de operação
  const transfer: Operation = {
    ...base,
    type: 'transfer',
    items: [item({ costCenter: '' })],
    destinationWarehouse: '',
  };
  const tr = checkDocument(transfer, stock);
  assert.equal(tr.rows[0].signal, 'error');
  assert.equal(tr.issues.filter((i) => i.message === 'Informe o centro de custo/obra ou o depósito destino.').length, 1);

  // linha em branco não acende
  const blank = checkDocument({ ...base, items: [item({ code: '', description: '', quantity: 0, unit: '', warehouseId: null })] }, stock);
  assert.equal(blank.rows[0].signal, 'none');
});

test('V3 Verificar lista as pendências com alvo para tocar', () => {
  const op: Operation = {
    id: 2,
    type: 'manifest',
    status: 'draft',
    operationDate: '2026-12-31',
    originWarehouse: '',
    originScope: 'all',
    destinationWarehouse: '',
    requesterName: '',
    authorizerName: '',
    clerkName: '',
    requesterMode: '',
    requesterText: '',
    requesterSignature: null,
    signatures: {},
    headerSnapshotJson: '',
    documentNumber: null,
    generatedFilePath: null,
    stockApplied: false,
    stockEffect: null,
    createdAt: 'x',
    updatedAt: 'x',
    finalizedAt: null,
    sentAt: null,
    items: [
      {
        position: 1,
        code: '000099',
        description: 'Item SAP',
        quantity: 1,
        unit: 'UN',
        costCenter: '',
        application: '',
        unitPrice: null,
        source: 'sap',
        warehouseId: null,
      },
    ],
  };
  const res = checkDocument(op, null);
  const msgs = res.issues.map((i) => i.message);
  assert.ok(msgs.includes('Preencha o nome: Entregue por.'));
  assert.ok(msgs.includes('Preencha o nome: Retirado por.'));
  assert.ok(msgs.includes('Informe o depósito emissor.'));
  assert.ok(msgs.includes('Informe o depósito destino.'));
  assert.ok(msgs.some((m) => m.includes('informe o preço unitário')));
  const price = res.issues.find((i) => i.message.includes('preço unitário'));
  assert.deepEqual(price?.target, { kind: 'cell', row: 0, column: 'unitPrice' });
  const msgEntregue = res.issues.find((i) => i.message.includes('Entregue por'));
  assert.deepEqual(msgEntregue?.target, { kind: 'field', field: 'deliveredBy' });
  assert.equal(res.errors, 5);
  assert.equal(res.warns, 1);
  assert.equal(res.issues.length, 6);
});


function historyOp(overrides: Partial<Operation>): Operation {
  return {
    id: 1,
    type: 'withdrawal',
    status: 'draft',
    operationDate: '2026-12-31',
    originWarehouse: 'ALMOX CENTRAL',
    originScope: 'all',
    destinationWarehouse: '',
    requesterName: '',
    authorizerName: '',
    clerkName: '',
    requesterMode: '',
    requesterText: '',
    requesterSignature: null,
    signatures: {},
    headerSnapshotJson: '',
    documentNumber: null,
    generatedFilePath: null,
    stockApplied: false,
    stockEffect: null,
    createdAt: 'x',
    updatedAt: 'x',
    finalizedAt: null,
    sentAt: null,
    items: [],
    ...overrides,
  };
}

test('V6 histórico: ordena por coluna e busca por número', () => {
  const a = historyOp({ id: 1, status: 'draft', operationDate: '2026-12-01', requesterName: 'Ana', itemCount: 1 });
  const b = historyOp({
    id: 2,
    status: 'finalized',
    operationDate: '2026-12-10',
    requesterName: 'Bruno',
    documentNumber: 'BX-2026-000002',
    itemCount: 3,
  });
  const c = historyOp({
    id: 3,
    type: 'manifest',
    status: 'sent_printed',
    operationDate: '2026-12-20',
    requesterName: 'Carla',
    documentNumber: 'RM-2026-000001',
    itemCount: 2,
  });
  const d = historyOp({
    id: 4,
    type: 'transfer',
    status: 'cancelled',
    operationDate: '2026-12-05',
    requesterName: 'Dora',
    documentNumber: 'TR-2026-000001',
    itemCount: 5,
  });
  const all = [a, b, d, c];

  assert.deepEqual(sortHistoryOps(all, 'number', 'asc').map((o) => o.documentNumber ?? ''),
    ['', 'BX-2026-000002', 'RM-2026-000001', 'TR-2026-000001']);
  assert.deepEqual(sortHistoryOps(all, 'date', 'desc').map((o) => o.id), [3, 2, 4, 1]);
  assert.deepEqual(sortHistoryOps(all, 'items', 'asc').map((o) => o.id), [1, 3, 2, 4]);
  assert.deepEqual(sortHistoryOps(all, 'status', 'asc').map((o) => o.id), [1, 2, 3, 4]);
  assert.deepEqual(sortHistoryOps(all, 'requester', 'desc').map((o) => o.id), [4, 3, 2, 1]);

  assert.deepEqual(filterHistoryByNumber(all, ' bx-2026-000002 ').map((o) => o.id), [2]);
  assert.deepEqual(filterHistoryByNumber(all, 'RM-2026').map((o) => o.id), [3]);
  assert.deepEqual(filterHistoryByNumber(all, '2026').map((o) => o.id), [2, 4, 3]);
  assert.equal(filterHistoryByNumber(all, '').length, 4);
});

test('V7 consulta de estoque: agrupa saldo por depósito e ignora linhas da Base SAP', () => {
  const rows: SearchResult[] = [
    { code: '000042', description: 'Parafuso', unit: 'UN', quantity: 4, unitPrice: null, warehouseId: 2, warehouseName: 'OFICINA', source: 'stock' },
    { code: '000042', description: 'Parafuso', unit: 'UN', quantity: 6, unitPrice: null, warehouseId: 1, warehouseName: 'ALMOX CENTRAL', source: 'stock' },
    { code: '000042', description: 'Parafuso', unit: 'UN', quantity: null, unitPrice: 2, warehouseId: null, warehouseName: '', source: 'sap' },
  ];
  const groups = groupStockConsult(rows);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].code, '000042');
  assert.equal(groups[0].total, 10);
  assert.deepEqual(groups[0].balances.map((b) => [b.warehouseName, b.quantity]), [
    ['ALMOX CENTRAL', 6],
    ['OFICINA', 4],
  ]);
  assert.deepEqual(groupStockConsult([rows[2]]), []);
});

test('V7 valores padrão: novo documento recebe almoxarife, depósito de origem e unidade/CC nas linhas', async () => {
  const { repo, wh } = await setup();
  await repo.setSetting('user_name', 'Carla Almoxarife');
  await repo.setSetting('default_origin_scope', String(wh['ALMOX CENTRAL']));
  await repo.setSetting('default_unit', 'PC');
  await repo.setSetting('default_cost_center', 'CC-9');

  const id = await createOperationWithDefaults(repo, 'withdrawal', '2026-12-31');
  const op = (await repo.getOperation(id))!;
  assert.equal(op.clerkName, 'Carla Almoxarife');
  assert.equal(op.originScope, String(wh['ALMOX CENTRAL']));
  assert.equal(op.originWarehouse, 'ALMOX CENTRAL');

  const manId = await createOperationWithDefaults(repo, 'manifest', '2026-12-31');
  const man = (await repo.getOperation(manId))!;
  assert.equal(man.clerkName, 'Carla Almoxarife');
  assert.equal(man.originScope ?? 'all', 'all');

  await repo.setSetting('default_origin_scope', 'all');
  const id2 = await createOperationWithDefaults(repo, 'transfer', '2026-12-31');
  const op2 = (await repo.getOperation(id2))!;
  assert.equal(op2.originScope, 'all');
  assert.equal(op2.originWarehouse, '');
});
