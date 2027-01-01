import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { unzipSync, zipSync, strFromU8, strToU8 } from 'fflate';
import { createNodeDb } from './helpers/nodeDb';
import { createMemoryFileStore } from './helpers/memoryStore';
import { MIGRATIONS, migrate, SCHEMA_VERSION } from '../src/db/schema';
import { Repo } from '../src/db/repo';
import { parseWorkbook } from '../src/core/xlsx/reader';
import { setCellString } from '../src/core/xlsx/xml';
import {
  analyzeTemplate,
  defaultHeaderValues,
  fillTemplate,
  normalizeTagName,
  sampleContext,
  type LabelBuildContext,
} from '../src/core/xlsx/labels';
import { validateXlsx } from '../src/core/xlsx/validate';
import { MANIFEST_MAPPING, REQUISITION_MAPPING } from '../src/core/xlsx/templates';
import { buildSitesTableXlsx, sitesTableFileName } from '../src/core/exportSites';
import {
  confirmSentPrinted,
  finalizeOperation,
  saveOperationSignature,
} from '../src/services/operations';
import type { Operation, OperationItem, OperationType } from '../src/core/types';

const ROOT = path.resolve(__dirname, '..');
const LABEL_REQ = new Uint8Array(fs.readFileSync(path.join(ROOT, 'assets/modelos/requisicao_interna_etiquetas.xlsx')));
const LABEL_MAN = new Uint8Array(
  fs.readFileSync(path.join(ROOT, 'assets/modelos/romaneio_fora_de_estoque_etiquetas.xlsx')),
);
const SIGNATURE = new Uint8Array(fs.readFileSync(path.join(ROOT, 'tests/fixtures/signature.png')));

function cellOf(wb: ReturnType<typeof parseWorkbook>, sheetName: string, ref: string): string {
  const m = /^([A-Z]+)(\d+)$/.exec(ref);
  if (!m) return '';
  let col = 0;
  for (const ch of m[1]) col = col * 26 + (ch.charCodeAt(0) - 64);
  const row = wb.sheets[sheetName]?.rows.find((r) => r.rowNumber === Number(m[2]));
  return row?.cells[col - 1] ?? '';
}

function patchZipTemplate(template: Uint8Array, edits: { cells?: Record<string, string>; sheet?: (xml: string) => string }): Uint8Array {
  const files = unzipSync(template) as Record<string, Uint8Array>;
  let xml = strFromU8(files['xl/worksheets/sheet1.xml']);
  for (const [ref, value] of Object.entries(edits.cells ?? {})) xml = setCellString(xml, ref, value);
  if (edits.sheet) xml = edits.sheet(xml);
  files['xl/worksheets/sheet1.xml'] = strToU8(xml);
  return zipSync(files, { level: 6 });
}

test('migração v3 converte dados legados e mantém compatibilidade', async () => {
  const db = createNodeDb();
  await db.exec(MIGRATIONS[0].sql);
  await db.exec('PRAGMA user_version = 1');
  await db.exec(MIGRATIONS[1].sql);
  await db.exec('PRAGMA user_version = 2');
  await db.run("INSERT INTO warehouse (name, managed) VALUES ('ALMOX LEGADO', 1)");
  await db.run("INSERT INTO cost_center (name) VALUES ('Obra Legada')");
  await db.run(
    `INSERT INTO operation (type, status, operation_date, requester_mode, requester_text, created_at, updated_at)
     VALUES ('withdrawal', 'draft', '2026-12-20', 'cost_center', 'Obra Legada', '2026-12-20T00:00:00.000Z', '2026-12-20T00:00:00.000Z')`,
  );
  await migrate(db);
  assert.equal(SCHEMA_VERSION, 6);
  const repo = new Repo(db);
  const sites = await repo.listSites();
  assert.deepEqual(sites.map((s) => s.name), ['Obra Legada']);
  const ccs = await repo.listCostCenters();
  assert.equal(ccs.length, 1);
  assert.equal(ccs[0].code, 'Obra Legada');
  assert.equal(ccs[0].name, 'Obra Legada');
  assert.equal(ccs[0].siteId, sites[0].id);
  const whs = await repo.listWarehouses(false);
  assert.equal(whs[0].source, 'imported');
  assert.equal(whs[0].siteId, null);
  const ops = await repo.listOperations();
  assert.equal(ops.length, 1);
  const op = await repo.getOperation(ops[0].id);
  assert.equal(op?.requesterMode, 'site');
  assert.equal(op?.originScope, 'all');
  const tables = (await db.all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table'")).map((r) => r.name);
  assert.ok(tables.includes('site'));
  assert.ok(tables.includes('custom_template'));
});

test('cadastros de obras, centros de custo, depósitos e tabela xlsx', async () => {
  const db = createNodeDb();
  await migrate(db);
  const repo = new Repo(db);

  const norte = await repo.addSite('Obra Norte');
  const sul = await repo.addSite('Obra Sul');
  await assert.rejects(() => repo.addSite('obra norte'), /Já existe/);
  await repo.renameSite(sul.id, 'Obra Leste');
  assert.ok((await repo.listSites()).some((s) => s.id === sul.id && s.name === 'Obra Leste'));

  const cc = await repo.addCostCenterFull({ siteId: norte.id, code: '29.10.38', description: 'Reforma bloco A' });
  assert.equal(cc.name, '29.10.38');
  assert.equal(cc.siteName, 'Obra Norte');
  await assert.rejects(
    () => repo.addCostCenterFull({ siteId: norte.id, code: '29.10.38' }),
    /já tem um centro de custo/,
  );
  await repo.updateCostCenter(cc.id, { code: '30.01', description: 'Pintura', siteId: sul.id });
  const updated = (await repo.listCostCenters()).find((c) => c.id === cc.id)!;
  assert.equal(updated.code, '30.01');
  assert.equal(updated.siteId, sul.id);

  const manual = await repo.addWarehouse('Depósito Obra Norte', { siteId: norte.id, managed: false });
  assert.equal(manual.source, 'manual');
  assert.equal(manual.siteId, norte.id);
  assert.equal(manual.managed, false);
  await repo.setWarehouseManaged(manual.id, true);
  assert.equal((await repo.listWarehouses(false)).find((w) => w.id === manual.id)?.managed, true);
  await repo.setWarehouseSite(manual.id, sul.id);
  assert.equal((await repo.listWarehouses(false)).find((w) => w.id === manual.id)?.siteId, sul.id);

  const custom = await repo.addCustomTemplate({
    kind: 'requisition',
    name: 'Modelo Teste',
    filePath: 'templates/teste.xlsx',
    tagsJson: JSON.stringify({ recognized: ['qtd'] }),
    headerValuesJson: JSON.stringify({ revisao: '001' }),
  });
  assert.equal((await repo.listCustomTemplates('requisition')).length, 1);
  await repo.updateCustomTemplate(custom.id, { name: 'Modelo Teste 2', headerValuesJson: JSON.stringify({ revisao: '002' }) });
  const loadedCustom = (await repo.listCustomTemplates())[0];
  assert.equal(loadedCustom.name, 'Modelo Teste 2');
  assert.equal(JSON.parse(loadedCustom.headerValuesJson ?? '{}').revisao, '002');
  await repo.deleteCustomTemplate(custom.id);
  assert.equal((await repo.listCustomTemplates()).length, 0);

  const sitesTable = buildSitesTableXlsx(await repo.listSites(), await repo.listCostCenters(), await repo.listWarehouses(false));
  validateXlsx(sitesTable);
  const wb = parseWorkbook(sitesTable);
  const sheet = 'Obras, centros e depósitos';
  assert.equal(cellOf(wb, sheet, 'A1'), 'Obra');
  assert.equal(cellOf(wb, sheet, 'B1'), 'Centro de custo');
  assert.equal(cellOf(wb, sheet, 'C1'), 'Depósitos da obra');
  const rows: string[] = [];
  for (const r of wb.sheets[sheet].rows) rows.push([0, 1, 2].map((c) => r.cells[c] ?? '').join('|'));
  assert.ok(rows.includes('Obra Norte||'));
  assert.ok(rows.includes('Obra Leste|30.01 - Pintura|Depósito Obra Norte'));
  assert.match(sitesTableFileName(new Date(2026, 11, 23)), /^obras_centros_depositos_20261223\.xlsx$/);
});

test('motor de etiquetas: análise, aliases, avisos e preenchimento', () => {
  assert.equal(normalizeTagName('Quantidade'), 'qtd');
  assert.equal(normalizeTagName('Descrição'), 'descricao');
  assert.equal(normalizeTagName('centro-custo'), 'centro_custo');
  assert.equal(normalizeTagName('data_revisão'), 'data_emissao');
  assert.equal(normalizeTagName('Valor Unitário'), 'preco_unit');
  assert.deepEqual(defaultHeaderValues('manifest', new Date(2026, 11, 23)), {
    codigo_formulario: 'FOR ALM 012',
    revisao: '001',
    data_emissao: '23/12/2026',
  });
  assert.deepEqual(defaultHeaderValues('requisition', new Date(2026, 11, 23)), {
    codigo_formulario: 'FOR ALM 01',
    revisao: '000',
    data_emissao: '12/07/2025',
  });

  const base = analyzeTemplate(LABEL_REQ);
  assert.ok(base.recognized.includes('solicitante'));
  assert.ok(base.recognized.includes('codigo_formulario'));
  assert.equal(base.hasItemTags, true);
  assert.deepEqual(base.unknown, []);
  assert.deepEqual(base.signatureWarnings, []);

  const modified = patchZipTemplate(LABEL_REQ, {
    cells: { B22: '{descricaoo}' },
    sheet: (xml) => xml.replace(/<mergeCell ref="A21:G21"\s*\/>/g, ''),
  });
  const analysis = analyzeTemplate(modified);
  assert.ok(analysis.unknown.some((u) => u.tag === 'descricaoo' && u.suggestion === 'descricao'));
  assert.ok(analysis.signatureWarnings.some((w) => w.includes('A21') && w.includes('pequeno')));

  const ctx: LabelBuildContext = {
    date: '2026-12-20',
    issueDate: new Date(2026, 11, 23),
    originWarehouse: 'ALMOX CENTRAL',
    destinationWarehouse: 'OFICINA',
    requesterName: 'Maria Souza',
    requesterMode: 'text',
    requesterText: 'Obra Norte',
    authorizerName: 'João Pereira',
    authorizerSignature: SIGNATURE,
    clerkName: 'Carlos Lima',
    clerkSignature: SIGNATURE,
    items: [
      { code: '000042', description: 'Parafuso', quantity: 2, unit: 'UN', costCenter: '29.10.38', application: 'Estrutura', unitPrice: 10.5, warehouseName: 'ALMOX CENTRAL' },
      { code: '000044', description: 'Cabo', quantity: 3.5, unit: 'M', costCenter: '30.01', application: 'Elétrica', unitPrice: 4, warehouseName: 'OFICINA' },
      { code: '000046', description: 'Broca', quantity: 1, unit: 'UN', costCenter: '', application: '', unitPrice: 7, warehouseName: 'ALMOX CENTRAL' },
    ],
    headerValues: { codigo_formulario: 'FOR ALM 01', revisao: '777', data_emissao: '01/02/2026' },
  };
  const bytes = fillTemplate(LABEL_REQ, ctx);
  validateXlsx(bytes);
  const wb = parseWorkbook(bytes);
  const sheetName = wb.sheetNames[0];
  assert.equal(cellOf(wb, sheetName, 'D3'), 'Código:\r\nFOR ALM 01');
  assert.equal(cellOf(wb, sheetName, 'H3'), 'Revisão: 777\r\nNº do documento: ');
  assert.equal(cellOf(wb, sheetName, 'Q3'), 'Data de emissão:\r\n01/02/2026');
  assert.ok(cellOf(wb, sheetName, 'T3').includes('20/12/2026'));
  assert.equal(cellOf(wb, sheetName, 'A5'), '2');
  assert.equal(cellOf(wb, sheetName, 'C5'), 'UN');
  assert.equal(cellOf(wb, sheetName, 'D5'), '000042');
  assert.equal(cellOf(wb, sheetName, 'G5'), 'Parafuso');
  assert.equal(cellOf(wb, sheetName, 'Q5'), '29.10.38');
  assert.equal(cellOf(wb, sheetName, 'A6'), '3,5');
  assert.equal(cellOf(wb, sheetName, 'D7'), '000046');
  assert.equal(cellOf(wb, sheetName, 'E5'), '');
  // Assim que as linhas extras são criadas, as assinaturas descem junto.
  assert.equal(cellOf(wb, sheetName, 'A23'), 'Obra Norte');
  assert.ok(cellOf(wb, sheetName, 'H24').includes('João Pereira'));
  const files = unzipSync(bytes) as Record<string, Uint8Array>;
  assert.equal(files['xl/calcChain.xml'], undefined);
  const sheetXml = strFromU8(files['xl/worksheets/sheet1.xml']);
  for (const sh of Object.values(wb.sheets)) {
    for (const row of sh.rows) {
      for (const value of Object.values(row.cells)) {
        assert.ok(!/\{[^{}]*\}/.test(String(value)), `não deve sobrar etiqueta: ${String(value)}`);
      }
    }
  }
  assert.ok(/<pageSetup[^>]*paperSize="9"[^>]*fitToWidth="1"/.test(sheetXml));
  assert.ok(/<pageSetUpPr fitToPage="1"/.test(sheetXml));
  const styles = strFromU8(files['xl/styles.xml']);
  assert.ok(styles.includes('horizontal="center"'));
  assert.ok(/Extension="png"[^>]*image\/png/.test(strFromU8(files['[Content_Types].xml'])));
  const drawing = Object.keys(files).find((k) => /^xl\/drawings\/drawing\d+\.xml$/.test(k));
  assert.ok(drawing);
  const drawingXml = strFromU8(files[drawing]);
  assert.equal((drawingXml.match(/<xdr:oneCellAnchor\b/g) ?? []).length, 2);

  // Modo assinatura preserva os sublinhados e posiciona a imagem sobre eles.
  const sigCtx: LabelBuildContext = {
    ...ctx,
    requesterMode: 'signature',
    requesterSignature: SIGNATURE,
  };
  const sigBytes = fillTemplate(LABEL_REQ, sigCtx);
  validateXlsx(sigBytes);
  const sigFiles = unzipSync(sigBytes) as Record<string, Uint8Array>;
  const sigWb = parseWorkbook(sigBytes);
  const sigSheet = sigWb.sheetNames[0];
  assert.ok(cellOf(sigWb, sigSheet, 'A23').includes('________'));
  for (const sh of Object.values(sigWb.sheets)) {
    for (const row of sh.rows) {
      for (const value of Object.values(row.cells)) {
        assert.ok(!/\{[^{}]*\}/.test(String(value)), `não deve sobrar etiqueta: ${String(value)}`);
      }
    }
  }
  const sigDrawing = Object.keys(sigFiles).find((k) => /^xl\/drawings\/drawing\d+\.xml$/.test(k));
  assert.ok(sigDrawing);
  assert.equal((strFromU8(sigFiles[sigDrawing]).match(/<xdr:oneCellAnchor\b/g) ?? []).length, 3);

  // Etiqueta desconhecida fica vazia e aliases funcionam.
  const unknownTpl = patchZipTemplate(LABEL_REQ, {
    cells: { B22: 'x{descricaoo}y', A5: '{quantidade}', C5: '{unidade}', D5: '{codigo}' },
  });
  const unknownBytes = fillTemplate(unknownTpl, { ...ctx, items: [ctx.items[0]] });
  validateXlsx(unknownBytes);
  const unknownWb = parseWorkbook(unknownBytes);
  const unknownSheet = unknownWb.sheetNames[0];
  assert.equal(cellOf(unknownWb, unknownSheet, 'A5'), '2');
  assert.equal(cellOf(unknownWb, unknownSheet, 'C5'), 'UN');
  assert.equal(cellOf(unknownWb, unknownSheet, 'B22'), 'xy');

  // Romaneio: várias origens por linha, total e assinaturas.
  const manCtx = sampleContext('2026-12-20');
  manCtx.headerValues = defaultHeaderValues('manifest', new Date(2026, 11, 23));
  manCtx.clerkSignature = SIGNATURE;
  manCtx.requesterSignature = SIGNATURE;
  manCtx.clerkName = 'Carlos Lima';
  manCtx.requesterName = 'Maria Souza';
  manCtx.requesterText = 'Maria Souza';
  manCtx.items = [
    { code: '', description: 'Parafuso', quantity: 2, unit: 'UN', costCenter: '', application: '', unitPrice: 10, warehouseName: 'ALMOX CENTRAL' },
    { code: '', description: 'Cabo', quantity: 1, unit: 'M', costCenter: '', application: '', unitPrice: 5, warehouseName: 'OFICINA' },
  ];
  const manBytes = fillTemplate(LABEL_MAN, manCtx);
  validateXlsx(manBytes);
  const manWb = parseWorkbook(manBytes);
  const manSheet = manWb.sheetNames[0];
  assert.ok(cellOf(manWb, manSheet, 'A4').includes('ALMOX CENTRAL / OFICINA'));
  assert.equal(cellOf(manWb, manSheet, 'C3'), 'FOR ALM 012');
  assert.equal(cellOf(manWb, manSheet, 'A6'), '1');
  assert.equal(cellOf(manWb, manSheet, 'B6'), 'Parafuso');
  assert.equal(cellOf(manWb, manSheet, 'B7'), 'Cabo');
  assert.equal(cellOf(manWb, manSheet, 'B8'), '');
  assert.ok(cellOf(manWb, manSheet, 'F36').includes('25'));
  const manFiles = unzipSync(manBytes) as Record<string, Uint8Array>;
  const manSheetXml = strFromU8(manFiles['xl/worksheets/sheet1.xml']);
  assert.ok(!/\{[^{}]*\}/.test(manSheetXml));
  const manDrawing = Object.keys(manFiles).find((k) => /^xl\/drawings\/drawing\d+\.xml$/.test(k));
  assert.ok(manDrawing);
  assert.equal((strFromU8(manFiles[manDrawing]).match(/<xdr:oneCellAnchor\b/g) ?? []).length, 2);
});

test('finalização com etiquetas salva snapshot, aplica estoque por linha e registra erro técnico', async () => {
  const db = createNodeDb();
  await migrate(db);
  const repo = new Repo(db);
  const store = createMemoryFileStore();
  await store.write('templates/req_etiquetas.xlsx', LABEL_REQ);
  await store.write('templates/man_etiquetas.xlsx', LABEL_MAN);
  const headers = { codigo_formulario: 'FOR ALM 01', revisao: '123', data_emissao: '05/05/2026' };
  await repo.upsertTemplate('requisition', 'templates/req_etiquetas.xlsx', '{}', JSON.stringify(headers));
  await repo.upsertTemplate('manifest', 'templates/man_etiquetas.xlsx', '{}', JSON.stringify(defaultHeaderValues('manifest')));
  await repo.replaceStock(
    [
      { code: '000042', description: 'Parafuso sextavado', quantity: 10, unit: 'UN', warehouseName: 'ALMOX CENTRAL' },
      { code: '000044', description: 'Cabo flexível', quantity: 4, unit: 'M', warehouseName: 'OFICINA' },
    ],
    { fileName: 'estoque.xlsx', mappingJson: '{}' },
  );
  await repo.replaceSap(
    [{ code: '000099', description: 'Item SAP', unitPrice: 7.5, unit: 'UN' }],
    { fileName: 'sap.xlsx', mappingJson: '{}' },
  );
  const whs = await repo.listWarehouses(false, false);
  const whId = (name: string) => whs.find((w) => w.name === name)!.id;
  const stock = await repo.getStockEntries(['000042', '000044']);
  const itemFrom = (code: string, wh: string, qty: number): OperationItem => {
    const s = stock.find((e) => e.code === code && e.warehouseId === whId(wh))!;
    return {
      position: 1,
      code,
      description: s.description,
      quantity: qty,
      unit: s.unit,
      costCenter: '29.10.38',
      application: 'Estrutura',
      unitPrice: null,
      source: 'stock',
      warehouseId: s.warehouseId,
    };
  };

  const makeDraft = async (type: OperationType, patch: Partial<Operation>, items: OperationItem[]) => {
    const id = await repo.createOperation(type, '2026-12-20');
    const op = (await repo.getOperation(id))!;
    Object.assign(op, patch);
    op.items = items.map((it, i) => ({ ...it, position: i + 1 }));
    await repo.saveDraft(op);
    return (await repo.getOperation(id))!;
  };

  const draft = await makeDraft(
    'withdrawal',
    {
      originScope: 'all',
      originWarehouse: '',
      requesterMode: 'site',
      requesterText: 'Obra Norte',
      requesterName: 'Obra Norte',
      authorizerName: 'João Pereira',
      clerkName: 'Carlos Lima',
    },
    [itemFrom('000042', 'ALMOX CENTRAL', 1), itemFrom('000044', 'OFICINA', 2)],
  );
  await saveOperationSignature(repo, store, draft.id, 'authorizer', SIGNATURE);
  await saveOperationSignature(repo, store, draft.id, 'clerk', SIGNATURE);
  const res = await finalizeOperation(repo, store, draft.id, new Date('2026-12-23T12:00:00.000Z'));
  assert.equal(res.operation.status, 'finalized');
  assert.ok(res.operation.headerSnapshotJson);
  const snap = JSON.parse(res.operation.headerSnapshotJson!) as { codigo_formulario: string; revisao: string; data_emissao: string; generatedAt: string };
  assert.equal(snap.codigo_formulario, 'FOR ALM 01');
  assert.equal(snap.revisao, '123');
  assert.equal(snap.data_emissao, '05/05/2026');
  assert.equal(snap.generatedAt, '2026-12-23T12:00:00.000Z');
  const generated = await store.read(res.filePath);
  validateXlsx(generated);
  const wb = parseWorkbook(generated);
  const sheet = wb.sheetNames[0];
  assert.ok(cellOf(wb, sheet, 'D3').includes('FOR ALM 01'));
  assert.ok(cellOf(wb, sheet, 'H3').includes('123'));
  assert.equal(cellOf(wb, sheet, 'B5') || '', '');
  assert.equal(cellOf(wb, sheet, 'G5'), 'Parafuso sextavado');
  assert.equal(cellOf(wb, sheet, 'G6'), 'Cabo flexível');
  assert.equal(cellOf(wb, sheet, 'A22'), 'Obra Norte');
  assert.equal(cellOf(wb, sheet, 'A23').trim(), 'Nome legível:');
  assert.equal(cellOf(wb, sheet, 'H23').trim(), 'Nome legível:  João Pereira');

  const sent = await confirmSentPrinted(repo, store, draft.id, new Date('2026-12-23T13:00:00.000Z'));
  assert.equal(sent.status, 'sent_printed');
  const after = await repo.getStockEntries(['000042', '000044']);
  assert.equal(after.find((e) => e.code === '000042' && e.warehouseId === whId('ALMOX CENTRAL'))?.quantity, 9);
  assert.equal(after.find((e) => e.code === '000044' && e.warehouseId === whId('OFICINA'))?.quantity, 2);

  const man = await makeDraft(
    'manifest',
    {
      originWarehouse: 'ALMOX CENTRAL',
      destinationWarehouse: 'OFICINA',
      clerkName: 'Carlos Lima',
      requesterName: 'Maria Souza',
    },
    [
      {
        position: 1,
        code: '000099',
        description: 'Item SAP',
        quantity: 1,
        unit: 'UN',
        costCenter: '',
        application: '',
        unitPrice: 7.5,
        source: 'sap',
        warehouseId: null,
      },
    ],
  );
  await saveOperationSignature(repo, store, man.id, 'clerk', SIGNATURE);
  await saveOperationSignature(repo, store, man.id, 'requester', SIGNATURE);
  const manRes = await finalizeOperation(repo, store, man.id, new Date('2026-12-23T14:00:00.000Z'));
  const manBytes = await store.read(manRes.filePath);
  validateXlsx(manBytes);
  const manWb = parseWorkbook(manBytes);
  const manSheet = manWb.sheetNames[0];
  assert.ok(cellOf(manWb, manSheet, 'A4').includes('ALMOX CENTRAL'));
  assert.ok(cellOf(manWb, manSheet, 'C4').includes('OFICINA'));
  assert.ok(cellOf(manWb, manSheet, 'F36').includes('7,50'));

  // Falha de geração: mensagem amigável, log técnico e rascunho preservado.
  await store.write('templates/quebrado.xlsx', new TextEncoder().encode('não é um xlsx'));
  await repo.upsertTemplate('requisition', 'templates/quebrado.xlsx', '{}', JSON.stringify(headers));
  const bad = await makeDraft(
    'withdrawal',
    {
      originScope: 'all',
      originWarehouse: '',
      requesterMode: 'site',
      requesterText: 'Obra Norte',
      requesterName: 'Obra Norte',
      authorizerName: 'João Pereira',
      clerkName: 'Carlos Lima',
    },
    [itemFrom('000042', 'ALMOX CENTRAL', 1)],
  );
  await saveOperationSignature(repo, store, bad.id, 'authorizer', SIGNATURE);
  await saveOperationSignature(repo, store, bad.id, 'clerk', SIGNATURE);
  await assert.rejects(
    () => finalizeOperation(repo, store, bad.id, new Date('2026-12-23T15:00:00.000Z')),
    /Não foi possível gerar o arquivo/,
  );
  const logs = Array.from(store.files.keys()).filter((k) => k.startsWith('backups/logs/generation_error_'));
  assert.equal(logs.length, 1);
  assert.ok(new TextDecoder().decode(store.files.get(logs[0])!).includes('quebrado.xlsx'));
  assert.equal((await repo.getOperation(bad.id))?.status, 'draft');
  assert.equal((await repo.getOperation(bad.id))?.generatedFilePath, null);
});

test('modelos embutidos com etiquetas são reconhecidos e restaurados com cabeçalho padrão', async () => {
  const reqLabels = analyzeTemplate(LABEL_REQ);
  assert.ok(reqLabels.hasItemTags);
  assert.ok(reqLabels.signatureWarnings.length === 0);
  const manLabels = analyzeTemplate(LABEL_MAN);
  assert.ok(manLabels.hasItemTags);
  assert.ok(manLabels.recognized.includes('deposito_origem'));
  assert.ok(manLabels.signatureWarnings.length === 0);
  // Modelos antigos com mapeamento fixo continuam suportados como fallback.
  assert.equal(REQUISITION_MAPPING.kind, 'requisition');
  assert.equal(MANIFEST_MAPPING.kind, 'manifest');
});
