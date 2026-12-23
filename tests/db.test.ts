import test from 'node:test';
import assert from 'node:assert/strict';
import { createNodeDb } from './helpers/nodeDb';
import { migrate } from '../src/db/schema';
import { Repo } from '../src/db/repo';
import { normalizeText } from '../src/core/text';

function stockRows(n: number) {
  const whs = ['ALMOX CENTRAL', 'OFICINA', 'OBRA NORTE'];
  return Array.from({ length: n }, (_, i) => ({
    code: String(100000 + i).padStart(8, '0'),
    description: `Parafuso sextavado M${i % 12} aço inox ${i % 97}${i % 5 === 0 ? ' com porca' : ' avulso'}`,
    quantity: ((i * 37) % 1000) / 4,
    unit: i % 2 === 0 ? 'UN' : 'KG',
    warehouseName: whs[i % 3],
  }));
}

test('T2 migrações rodam, são idempotentes e criam as tabelas da seção 4', async () => {
  const db = createNodeDb();
  await migrate(db);
  await migrate(db);
  const v = await db.get<{ user_version: number }>('PRAGMA user_version');
  assert.equal(v?.user_version, 3);
  const tables = await db.all<{ name: string }>("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name");
  const names = tables.map((t) => t.name);
  for (const t of ['warehouse', 'stock_item', 'sap_item', 'import_log', 'doc_template', 'operation', 'operation_item', 'stock_backup', 'setting', 'cost_center', 'site', 'custom_template']) {
    assert.ok(names.includes(t), `tabela ${t}`);
  }
  const fk = await db.get<{ foreign_keys: number }>('PRAGMA foreign_keys');
  assert.equal(fk?.foreign_keys, 1);
});

test('T2 lê e escreve estoque com zeros à esquerda, setting, log e depósitos', async () => {
  const db = createNodeDb();
  await migrate(db);
  const repo = new Repo(db);
  const rows = stockRows(12);
  rows[0].code = '000042';
  const res = await repo.replaceStock(rows, { fileName: 'estoque.xlsx', mappingJson: '{"code":0}' });
  assert.equal(res.imported, 12);
  assert.equal(res.warehouses, 3);
  assert.equal(await repo.countStockItems(), 12);
  const whs = await repo.listWarehouses();
  assert.equal(whs.length, 3);
  const search = await repo.searchStock('000042');
  assert.equal(search[0].code, '000042');
  assert.equal(search[0].warehouseName, 'ALMOX CENTRAL');
  const log = await repo.lastImport('stock');
  assert.equal(log?.rowCount, 12);
  assert.equal(log?.fileName, 'estoque.xlsx');
  await repo.setSetting('mostrar_status_opcionais', '1');
  assert.equal(await repo.getSetting('mostrar_status_opcionais'), '1');
  const wCentral = whs.find((w) => w.name === 'ALMOX CENTRAL')!;
  const wOficina = whs.find((w) => w.name === 'OFICINA')!;
  const draftId = await repo.createOperation('transfer', '2026-12-20');
  await repo.saveDraft({
    ...(await repo.getOperation(draftId))!,
    originWarehouse: 'ALMOX CENTRAL',
    destinationWarehouse: 'OFICINA',
  });
  await repo.renameWarehouse(wOficina.id, 'Oficina Nova');
  const draftAfter = await repo.getOperation(draftId);
  assert.equal(draftAfter?.originWarehouse, 'ALMOX CENTRAL');
  assert.equal(draftAfter?.destinationWarehouse, 'Oficina Nova');
  await repo.renameWarehouse(wCentral.id, 'Depósito Central');
  assert.equal((await repo.findWarehouseByName('depósito central'))?.id, wCentral.id);
  assert.equal((await repo.getOperation(draftId))?.originWarehouse, 'Depósito Central');
  await assert.rejects(() => repo.renameWarehouse(wCentral.id, 'oficina nova'), /Já existe/);
  await repo.setWarehouseActive(wOficina.id, false);
  assert.equal((await repo.listWarehouses(true)).length, 2);
  const r2 = await repo.searchStock(rows[0].code);
  assert.equal(r2[0].warehouseName, 'Depósito Central');
});

test('T2 reimportar substitui o estoque mantendo histórico de operações', async () => {
  const db = createNodeDb();
  await migrate(db);
  const repo = new Repo(db);
  await repo.replaceStock(stockRows(10), { fileName: 'a.xlsx', mappingJson: '{}' });
  const opId = await repo.createOperation('withdrawal', '2026-12-20');
  const op = await repo.getOperation(opId);
  op!.requesterName = 'Ana';
  op!.items = [{ position: 1, code: '00010000', description: 'x', quantity: 2, unit: 'UN', costCenter: '', application: '', unitPrice: null, source: 'stock', warehouseId: null }];
  await repo.saveDraft(op!);
  await repo.replaceStock(stockRows(5), { fileName: 'b.xlsx', mappingJson: '{}' });
  assert.equal(await repo.countStockItems(), 5);
  const kept = await repo.getOperation(opId);
  assert.equal(kept?.items.length, 1);
  assert.equal(kept?.requesterName, 'Ana');
  assert.equal((await repo.listOperations()).length, 1);
});

test('T2 busca ranqueia prefixo antes de contém, descrição sem acento, 30 resultados e depósito separado', async () => {
  const db = createNodeDb();
  await migrate(db);
  const repo = new Repo(db);
  await repo.replaceStock(
    [
      { code: 'ABC100', description: 'Cabo elétrico azul', quantity: 5, unit: 'M', warehouseName: 'A' },
      { code: 'XABC101', description: 'Cabo elétrico vermelho', quantity: 3, unit: 'M', warehouseName: 'A' },
      { code: 'ZZZ999', description: 'Cabo elétrico azul', quantity: 7, unit: 'M', warehouseName: 'B' },
      { code: 'ABC100', description: 'Cabo elétrico azul', quantity: 9, unit: 'M', warehouseName: 'B' },
    ],
    { fileName: 't.xlsx', mappingJson: '{}' },
  );
  const r = await repo.searchStock('ABC10');
  assert.equal(r.length, 3);
  assert.equal(r[0].code, 'ABC100');
  assert.equal(r[1].code, 'ABC100');
  assert.equal(r[2].code, 'XABC101');
  const desc = await repo.searchStock('cabo azul');
  assert.equal(desc.length, 3);
  assert.deepEqual(new Set(desc.map((x) => `${x.code}|${x.warehouseName}`)), new Set(['ABC100|A', 'ABC100|B', 'ZZZ999|B']));
  const accented = await repo.searchStock('ELETRICO');
  assert.equal(accented.length, 4);
  const partial = await repo.searchStock('cabo vermelho'); // 'vermelho' appears, 'cabo' appears
  assert.equal(partial.length, 1);
  assert.equal(partial[0].code, 'XABC101');
  assert.equal((await repo.searchStock('cabo inexistente')).length, 0);
  assert.equal((await repo.searchStock('   ')).length, 0);
  const limited = await repo.searchStock('cabo', { limit: 2 });
  assert.equal(limited.length, 2);
});

test('T2 SAP: importa, consulta por código e busca com normalização', async () => {
  const db = createNodeDb();
  await migrate(db);
  const repo = new Repo(db);
  const res = await repo.replaceSap(
    [
      { code: '000123', description: 'Óleo lubrificante 20L', unitPrice: 189.9, unit: 'GL' },
      { code: '000124', description: 'Filtro de óleo', unitPrice: 42.5, unit: 'UN' },
    ],
    { fileName: 'sap.xlsx', mappingJson: '{}' },
  );
  assert.equal(res.imported, 2);
  assert.equal((await repo.getSapItem('000123'))?.unitPrice, 189.9);
  assert.equal((await repo.getSapItem('123')), null);
  const s = await repo.searchSap('oleo');
  assert.equal(s.length, 2);
  assert.equal(s[0].source, 'sap');
  assert.equal(s[0].unitPrice, 189.9);
  assert.equal((await repo.countSapItems()), 2);
});

test('T2 operações: rascunho, itens, filtros e pendentes', async () => {
  const db = createNodeDb();
  await migrate(db);
  const repo = new Repo(db);
  const id1 = await repo.createOperation('withdrawal', '2026-12-20');
  const op = (await repo.getOperation(id1))!;
  op.requesterName = 'Ana';
  op.clerkName = 'Pedro';
  op.items = [
    { position: 1, code: 'C1', description: 'Item 1', quantity: 2, unit: 'UN', costCenter: 'CC1', application: 'App', unitPrice: null, source: 'stock', warehouseId: 1 },
    { position: 2, code: 'C2', description: 'Item 2', quantity: 1.5, unit: 'KG', costCenter: 'CC2', application: '', unitPrice: null, source: 'stock', warehouseId: 1 },
  ];
  await repo.saveDraft(op);
  const got = (await repo.getOperation(id1))!;
  assert.equal(got.status, 'draft');
  assert.equal(got.items.length, 2);
  assert.equal(got.items[1].quantity, 1.5);
  assert.equal(got.requesterName, 'Ana');
  assert.equal(got.itemCount, 2);
  assert.deepEqual(await repo.distinctCostCenters(), ['CC1', 'CC2']);
  assert.equal((await repo.listDrafts()).length, 1);

  const id2 = await repo.createOperation('manifest', '2026-12-19');
  await repo.updateOperationFields(id2, { status: 'finalized', finalizedAt: '2026-12-19T10:00:00.000Z' });
  const id3 = await repo.createOperation('transfer', '2026-11-01');
  await repo.updateOperationFields(id3, { status: 'cancelled' });

  assert.equal((await repo.listOperations()).length, 3);
  assert.equal((await repo.listOperations({ pendingOnly: true })).length, 2);
  assert.equal((await repo.listOperations({ type: 'manifest' })).length, 1);
  assert.equal((await repo.listOperations({ status: 'cancelled' })).length, 1);
  assert.equal((await repo.listOperations({ dateFrom: '2026-12-01', dateTo: '2026-12-31' })).length, 2);
  assert.equal((await repo.listOperations({ dateTo: '2026-11-30' })).length, 1);
});

test('T2 backup: registra e lista os mais recentes', async () => {
  const db = createNodeDb();
  await migrate(db);
  const repo = new Repo(db);
  for (let i = 0; i < 3; i++) {
    await repo.addBackup({ createdAt: `2026-12-2${i}T10:00:00.000Z`, reason: 'reimport', operationId: null, filePath: `backups/b${i}.json` });
  }
  const list = await repo.listBackups();
  assert.equal(list.length, 3);
  assert.equal(list[0].filePath, 'backups/b2.json');
  await repo.deleteBackupRow(list[0].id);
  assert.equal((await repo.listBackups()).length, 2);
  assert.equal(normalizeText('  Ação  ÚNICA '), 'acao unica');
});

test('T3/T4 desempenho: importa 50 mil itens e busca em menos de 150 ms', async () => {
  const db = createNodeDb();
  await migrate(db);
  const repo = new Repo(db);
  const t0 = performance.now();
  await repo.replaceStock(stockRows(50000), { fileName: 'estoque_50k.xlsx', mappingJson: '{}' });
  const importMs = performance.now() - t0;
  assert.equal(await repo.countStockItems(), 50000);

  const queries = ['0012', 'parafuso inox', 'com porca', 'm7 aco', 'zzz inexistente'];
  const times: number[] = [];
  for (const q of queries) {
    const s = performance.now();
    const r = await repo.searchStock(q);
    const e = performance.now() - s;
    times.push(e);
    assert.ok(r.length <= 30, `limite de 30 para ${q}`);
    assert.ok(e < 150, `busca "${q}" levou ${e.toFixed(1)} ms`);
  }
  console.log(`  import 50k via repo: ${importMs.toFixed(0)} ms; buscas: ${times.map((t) => t.toFixed(1)).join(', ')} ms`);
  const prefix = await repo.searchStock('0012');
  assert.ok(prefix.length > 0);
  const exact = await repo.searchStock('00100000');
  assert.equal(exact[0].code, String(100000).padStart(8, '0'));
});
