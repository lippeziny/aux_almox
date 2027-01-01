import test from 'node:test';
import assert from 'node:assert/strict';
import { createMemoryFileStore } from './helpers/memoryStore';
import { matchCostCenters, resolveCostCenterValue } from '../src/core/costCenter';
import { slugify } from '../src/core/text';
import {
  DONE_DIR,
  DRAFT_DIR,
  archiveBaseName,
  archiveSubject,
  doneArchivePath,
  draftArchivePath,
  archiveFinalizedCopy,
  removeDraftArchive,
  saveDraftArchive,
} from '../src/services/docArchive';
import type { CostCenter, Operation } from '../src/core/types';

const centers: CostCenter[] = [
  { id: 1, name: '20.10.40', code: '20.10.40', description: 'Oficina Central', siteId: null },
  { id: 2, name: '20.10.38', code: '20.10.38', description: 'Manutenção Predial', siteId: null },
  { id: 3, name: '30.01.00', code: '30.01.00', description: 'Administração', siteId: null },
];

test('centro de custo: lista inicial sem digitar e melhor match no topo', () => {
  const all = matchCostCenters(centers, '');
  assert.deepEqual(all.map((c) => c.code), ['20.10.38', '20.10.40', '30.01.00']);
  assert.equal(matchCostCenters(centers, '').length, 3);

  const exact = matchCostCenters(centers, '20.10.38');
  assert.equal(exact[0].code, '20.10.38');
  assert.deepEqual(exact.map((c) => c.code), ['20.10.38']);

  const prefix = matchCostCenters(centers, '20.10');
  assert.deepEqual(prefix.map((c) => c.code), ['20.10.38', '20.10.40']);

  const byName = matchCostCenters(centers, 'manutencao');
  assert.equal(byName[0].code, '20.10.38');
  assert.equal(byName.length, 1);

  const byNamePartial = matchCostCenters(centers, 'ADMIN');
  assert.equal(byNamePartial[0].code, '30.01.00');

  assert.deepEqual(matchCostCenters(centers, '999'), []);
  assert.equal(matchCostCenters(centers, '', 2).length, 2);
});

test('centro de custo: coluna recebe sempre o código; nome digitado vira código', () => {
  assert.equal(resolveCostCenterValue(centers, '20.10.38'), '20.10.38');
  assert.equal(resolveCostCenterValue(centers, ' 20.10.40 '), '20.10.40');
  assert.equal(resolveCostCenterValue(centers, 'manutenção predial'), '20.10.38');
  assert.equal(resolveCostCenterValue(centers, 'OFICINA CENTRAL'), '20.10.40');
  assert.equal(resolveCostCenterValue(centers, '99.99'), '99.99');
  assert.equal(resolveCostCenterValue(centers, '   '), '');
});

test('slug do assunto: sem acentos, espaços viram hífen, corta no limite', () => {
  assert.equal(slugify('João da Silva'), 'joao-da-silva');
  assert.equal(slugify('  Parafuso 5/16 x 3  '), 'parafuso-5-16-x-3');
  assert.equal(slugify('Água & Sabão'), 'agua-sabao');
  assert.equal(slugify('', 40), '');
  assert.equal(slugify('a'.repeat(60), 10).length, 10);
});

function op(overrides: Partial<Operation> = {}): Operation {
  return {
    id: 7,
    type: 'withdrawal',
    status: 'draft',
    operationDate: '2026-12-31',
    originWarehouse: 'ALMOX CENTRAL',
    originScope: 'all',
    destinationWarehouse: '',
    requesterName: 'João da Silva',
    authorizerName: '',
    clerkName: 'Carla',
    requesterMode: 'text',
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
        code: '76100300220',
        description: 'PARAFUSO 5/16 X 3',
        quantity: 2,
        unit: 'UN',
        costCenter: '20.10.38',
        application: '',
        unitPrice: null,
        source: 'stock',
        warehouseId: 1,
      },
    ],
    ...overrides,
  };
}

test('arquivo do app: pasta documentos com rascunhos e realizadas, nome tipo_assunto_id_data', () => {
  assert.equal(archiveSubject(op()), 'joao-da-silva');
  assert.equal(archiveBaseName(op()), 'baixa_joao-da-silva_7_2026-12-31');
  assert.equal(draftArchivePath(op()), `${DRAFT_DIR}/baixa_joao-da-silva_7_2026-12-31.json`);
  assert.equal(doneArchivePath(op()), `${DONE_DIR}/baixa_joao-da-silva_7_2026-12-31.xlsx`);
  assert.equal(DRAFT_DIR, 'documentos/rascunhos');
  assert.equal(DONE_DIR, 'documentos/realizadas');

  assert.equal(archiveSubject(op({ type: 'manifest', requesterName: '', items: [] })), 'almox-central');
  assert.equal(
    archiveBaseName(op({ type: 'transfer', requesterName: '', destinationWarehouse: 'OFICINA', operationDate: '2027-01-02' })),
    'transferencia_oficina_7_2027-01-02',
  );
  assert.equal(
    archiveBaseName(op({ requesterName: '', originWarehouse: '', destinationWarehouse: '' })),
    'baixa_parafuso-5-16-x-3_7_2026-12-31',
  );
  assert.equal(
    archiveBaseName(op({ requesterName: '', originWarehouse: '', destinationWarehouse: '', items: [] })),
    'baixa_documento_7_2026-12-31',
  );
  assert.equal(
    archiveBaseName(op({ type: 'manifest', requesterName: 'Obra Norte' })),
    'romaneio_obra-norte_7_2026-12-31',
  );
});

test('arquivo do app: rascunho grava JSON completo e apaga cópia antiga quando o assunto muda', async () => {
  const fs = createMemoryFileStore();
  await saveDraftArchive(fs, op(), '2026-12-31T10:00:00.000Z');
  const first = draftArchivePath(op());
  assert.ok(fs.files.has(first));
  const saved = JSON.parse(new TextDecoder().decode(fs.files.get(first)));
  assert.equal(saved.kind, 'rascunho');
  assert.equal(saved.tipo, 'withdrawal');
  assert.equal(saved.assunto, 'joao-da-silva');
  assert.equal(saved.id, 7);
  assert.equal(saved.data, '2026-12-31');
  assert.equal(saved.itens.length, 1);
  assert.equal(saved.itens[0].codigo, '76100300220');

  await saveDraftArchive(fs, op({ requesterName: 'Maria' }), '2026-12-31T10:05:00.000Z');
  assert.ok(!fs.files.has(first));
  assert.ok(fs.files.has(draftArchivePath(op({ requesterName: 'Maria' }))));

  await removeDraftArchive(fs, op());
  assert.equal([...fs.files.keys()].filter((k) => k.startsWith(`${DRAFT_DIR}/`)).length, 0);
});

test('arquivo do app: finalizar copia o xlsx para realizadas e limpa o rascunho', async () => {
  const fs = createMemoryFileStore();
  const draft = op();
  await saveDraftArchive(fs, draft, '2026-12-31T10:00:00.000Z');
  await fs.write('generated/BX_20261231_1000.xlsx', new Uint8Array([1, 2, 3]));
  const done = op({ status: 'finalized', documentNumber: 'BX-2026-000007' });
  await archiveFinalizedCopy(fs, done, 'generated/BX_20261231_1000.xlsx');
  assert.ok(fs.files.has(doneArchivePath(done)));
  assert.deepEqual([...(fs.files.get(doneArchivePath(done)) ?? [])], [1, 2, 3]);
  assert.equal([...fs.files.keys()].filter((k) => k.startsWith(`${DRAFT_DIR}/`)).length, 0);

  await saveDraftArchive(fs, draft, '2026-12-31T10:00:00.000Z');
  await removeDraftArchive(fs, draft);
  assert.equal([...fs.files.keys()].filter((k) => k.startsWith(`${DRAFT_DIR}/`)).length, 0);
  assert.ok(fs.files.has(doneArchivePath(done)));
});
