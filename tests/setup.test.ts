import test from 'node:test';
import assert from 'node:assert/strict';
import { createNodeDb } from './helpers/nodeDb';
import { createMemoryFileStore } from './helpers/memoryStore';
import { migrate } from '../src/db/schema';
import { Repo } from '../src/db/repo';
import {
  clearDefaultClerkSignature,
  createOperationWithDefaults,
  deleteDraftOperation,
  removeOperationSignature,
  saveDefaultClerkSignature,
} from '../src/services/operations';
import {
  DEFAULT_CLERK_SIGNATURE_KEY,
  DEFAULT_CLERK_SIGNATURE_PATH,
} from '../src/services/fileStore';
import {
  SETUP_DONE_KEY,
  SETUP_STEPS,
  checkSetupWarehouses,
  validateSetupName,
  warehouseLabel,
} from '../src/core/setup';
import type { Warehouse } from '../src/core/types';

const SIGNATURE = new Uint8Array([137, 80, 78, 71, 1, 2, 3, 4]);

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
  const list = await repo.listWarehouses(false);
  const wh: Record<string, Warehouse> = {};
  for (const w of list) wh[w.name] = w;
  return { repo, files, wh };
}

test('setup: passos na ordem aprovada e rótulo com apelido', () => {
  assert.deepEqual(
    SETUP_STEPS.map((s) => s.id),
    ['welcome', 'name', 'signature', 'stock', 'sites', 'sap', 'templates', 'defaults', 'review'],
  );
  assert.equal(warehouseLabel({ name: 'ALMOX CENTRAL', nickname: '' }), 'ALMOX CENTRAL');
  assert.equal(warehouseLabel({ name: 'ALMOX CENTRAL', nickname: '  Depósito A ' }), 'Depósito A');
  assert.equal(validateSetupName('   '), 'Informe seu nome para continuar.');
  assert.equal(validateSetupName('Carla'), null);
});

test('setup: nome e depósitos com apelido são validados', () => {
  const base = { active: true, nickname: '', managed: true };
  const noManaged = checkSetupWarehouses([{ ...base, id: 1, name: 'A', managed: false }]);
  assert.deepEqual(noManaged.map((i) => i.kind), ['no_managed']);

  const missing = checkSetupWarehouses([{ ...base, id: 1, name: 'ALMOX CENTRAL', nickname: '' }]);
  assert.deepEqual(missing.map((i) => [i.kind, i.warehouseId]), [['missing_nickname', 1]]);

  const dup = checkSetupWarehouses([
    { ...base, id: 1, name: 'A', nickname: 'Ferramentas' },
    { ...base, id: 2, name: 'B', nickname: 'ferramentas' },
  ]);
  assert.deepEqual(dup.map((i) => [i.kind, i.warehouseId]), [['duplicate_nickname', 2]]);

  const inactiveUnmanagedIgnored = checkSetupWarehouses([
    { ...base, id: 1, name: 'A', nickname: 'Almox 1' },
    { ...base, id: 2, name: 'B', nickname: '', managed: false },
    { ...base, id: 3, name: 'C', nickname: '', managed: true, active: false },
  ]);
  assert.deepEqual(inactiveUnmanagedIgnored, []);
});

test('schema v6: apelido do depósito é gravado e aparece na busca de estoque', async () => {
  const { repo, wh } = await setup();
  assert.equal(wh['ALMOX CENTRAL'].nickname, '');

  const created = await repo.addWarehouse('ALMOX FERRAMENTAS', { managed: true, nickname: 'Ferram.' });
  assert.equal(created.nickname, 'Ferram.');
  assert.equal((await repo.getWarehouse(created.id))?.nickname, 'Ferram.');

  await repo.setWarehouseNickname(wh['ALMOX CENTRAL'].id, 'Central');
  const results = await repo.searchStock('parafuso');
  assert.equal(results.length, 1);
  assert.equal(results[0].warehouseName, 'Central');
  assert.equal(results[0].code, '000042');

  await repo.setWarehouseNickname(wh['ALMOX CENTRAL'].id, '');
  const back = await repo.searchStock('parafuso');
  assert.equal(back[0].warehouseName, 'ALMOX CENTRAL');
});

test('assinatura padrão: novas operações recebem o traço e o arquivo compartilhado é preservado', async () => {
  const { repo, files } = await setup();
  await repo.setSetting('user_name', 'Carla Almoxarife');

  const saved = await saveDefaultClerkSignature(repo, files, SIGNATURE);
  assert.equal(saved, DEFAULT_CLERK_SIGNATURE_PATH);
  assert.equal(await repo.getSetting(DEFAULT_CLERK_SIGNATURE_KEY), DEFAULT_CLERK_SIGNATURE_PATH);
  assert.equal(await files.exists(DEFAULT_CLERK_SIGNATURE_PATH), true);

  const opId = await createOperationWithDefaults(repo, 'withdrawal', '2027-01-01', files);
  const op = (await repo.getOperation(opId))!;
  assert.equal(op.clerkName, 'Carla Almoxarife');
  assert.equal(op.signatures.clerk, DEFAULT_CLERK_SIGNATURE_PATH);

  // Remover a assinatura do rascunho não apaga o arquivo padrão.
  await removeOperationSignature(repo, files, opId, 'clerk');
  assert.equal((await repo.getOperation(opId))!.signatures.clerk, undefined);
  assert.equal(await files.exists(DEFAULT_CLERK_SIGNATURE_PATH), true);

  // Excluir um rascunho que usa a assinatura padrão não apaga o arquivo padrão.
  const op2 = await createOperationWithDefaults(repo, 'transfer', '2027-01-01', files);
  assert.equal((await repo.getOperation(op2))!.signatures.clerk, DEFAULT_CLERK_SIGNATURE_PATH);
  await deleteDraftOperation(repo, files, op2);
  assert.equal(await files.exists(DEFAULT_CLERK_SIGNATURE_PATH), true);

  // Enquanto houver operação referenciando, limpar o padrão mantém o arquivo.
  const op3 = await createOperationWithDefaults(repo, 'manifest', '2027-01-01', files);
  await clearDefaultClerkSignature(repo, files);
  assert.equal(await repo.getSetting(DEFAULT_CLERK_SIGNATURE_KEY), '');
  assert.equal(await files.exists(DEFAULT_CLERK_SIGNATURE_PATH), true);

  // Sem referência, limpar remove o arquivo e novas operações não recebem assinatura.
  await deleteDraftOperation(repo, files, op3);
  await clearDefaultClerkSignature(repo, files);
  assert.equal(await files.exists(DEFAULT_CLERK_SIGNATURE_PATH), false);
  const op4 = await createOperationWithDefaults(repo, 'withdrawal', '2027-01-01', files);
  assert.equal((await repo.getOperation(op4))!.signatures.clerk, undefined);
});

test('conclusão do setup fica gravada em initial_setup_done', async () => {
  const { repo } = await setup();
  assert.equal(await repo.getSetting(SETUP_DONE_KEY), null);
  await repo.setSetting(SETUP_DONE_KEY, '1');
  assert.equal(await repo.getSetting(SETUP_DONE_KEY), '1');
});
