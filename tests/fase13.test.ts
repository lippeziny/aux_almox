import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { unzipSync, strFromU8 } from 'fflate';
import { createNodeDb } from './helpers/nodeDb';
import { createMemoryFileStore } from './helpers/memoryStore';
import { migrate, SCHEMA_VERSION } from '../src/db/schema';
import { Repo } from '../src/db/repo';
import { parseWorkbook } from '../src/core/xlsx/reader';
import {
  DEFAULT_SIGNATURE_BOX,
  fillTemplate,
  normalizeSignatureBox,
  parseSignatureBoxes,
  sampleContext,
  type LabelBuildContext,
} from '../src/core/xlsx/labels';
import { validateXlsx } from '../src/core/xlsx/validate';
import { operationWarnings, validateForFinalize } from '../src/core/validation';
import { saveOperationSignature } from '../src/services/operations';
import type { Operation } from '../src/core/types';

const ROOT = path.resolve(__dirname, '..');
const LABEL_REQ = new Uint8Array(fs.readFileSync(path.join(ROOT, 'assets/modelos/requisicao_interna_etiquetas.xlsx')));
const SIGNATURE = new Uint8Array(fs.readFileSync(path.join(ROOT, 'tests/fixtures/signature.png')));

function cellOf(wb: ReturnType<typeof parseWorkbook>, sheetName: string, ref: string): string {
  const m = /^([A-Z]+)(\d+)$/.exec(ref);
  if (!m) return '';
  let col = 0;
  for (const ch of m[1]) col = col * 26 + (ch.charCodeAt(0) - 64);
  const row = wb.sheets[sheetName]?.rows.find((r) => r.rowNumber === Number(m[2]));
  return row?.cells[col - 1] ?? '';
}

function baseOperation(overrides: Partial<Operation> = {}): Operation {
  return {
    id: 1,
    type: 'withdrawal',
    status: 'draft',
    operationDate: '2026-12-23',
    requesterMode: 'signature',
    requesterName: 'Maria Souza',
    requesterText: '',
    requesterSignature: 'sig-requester.png',
    authorizerName: '',
    authorizerSignature: null,
    clerkName: 'Carlos Lima',
    clerkSignature: null,
    signatures: { requester: 'sig-requester.png' },
    originScope: 'all',
    originWarehouse: '',
    destinationWarehouse: '',
    items: [
      {
        position: 1,
        code: '76170400010',
        description: 'CAMISA AZUL',
        quantity: 2,
        unit: 'UN',
        unitPrice: 10,
        costCenter: '29.10.38',
        application: 'REPOSIÇÃO',
        warehouseId: 1,
        warehouseName: 'ALMOX CENTRAL',
      },
    ],
    createdAt: '2026-12-23T00:00:00.000Z',
    updatedAt: '2026-12-23T00:00:00.000Z',
    ...overrides,
  } as Operation;
}

test('migração v4 guarda posição das assinaturas em modelo ativo e personalizado', async () => {
  const db = createNodeDb();
  await migrate(db);
  assert.equal(SCHEMA_VERSION, 4);
  const repo = new Repo(db);
  const boxJson = JSON.stringify({ solicitante: { xPct: 10, yPct: 20, wPct: 60, hPct: 50 } });
  await repo.upsertTemplate('requisition', '/tmp/modelo.xlsx', '{}', '{"codigo_formulario":"FOR ALM 01"}', boxJson);
  const active = await repo.getTemplate('requisition');
  assert.equal(active?.signatureBoxesJson, boxJson);
  await repo.updateTemplateSignatureBoxes('requisition', JSON.stringify({ almoxarife: DEFAULT_SIGNATURE_BOX }));
  assert.match((await repo.getTemplate('requisition'))?.signatureBoxesJson ?? '', /almoxarife/);

  const custom = await repo.addCustomTemplate({
    kind: 'requisition',
    name: 'Modelo Teste',
    filePath: '/tmp/custom.xlsx',
    tagsJson: '["solicitante"]',
    headerValuesJson: '{}',
    signatureBoxesJson: boxJson,
  });
  const listed = await repo.listCustomTemplates('requisition');
  assert.equal(listed[0].signatureBoxesJson, boxJson);
  const nextBox = JSON.stringify({ autorizador: { xPct: 0, yPct: 0, wPct: 40, hPct: 40 } });
  await repo.updateCustomTemplate(custom.id, { signatureBoxesJson: nextBox });
  const reloaded = (await repo.listCustomTemplates('requisition')).find((t) => t.id === custom.id);
  assert.equal(reloaded?.signatureBoxesJson, nextBox);
});

test('C2 valida solicitante pessoa/obra, almoxarife e autorizador opcional', () => {
  assert.deepEqual(validateForFinalize(baseOperation()), []);
  assert.deepEqual(operationWarnings(baseOperation()), []);

  const noName = validateForFinalize(baseOperation({ requesterName: '', requesterText: '' }));
  assert.ok(noName.includes('Solicitante: falta o nome.'));
  assert.ok(!noName.includes('Solicitante: falta a assinatura.'));

  const noSignature = validateForFinalize(baseOperation({ requesterSignature: null, signatures: {} }));
  assert.ok(noSignature.includes('Solicitante: falta a assinatura.'));
  assert.ok(!noSignature.includes('Solicitante: falta o nome.'));

  const noClerk = validateForFinalize(baseOperation({ clerkName: '', signatures: { requester: 'sig.png' } }));
  assert.ok(noClerk.includes('Almoxarife: falta o nome ou a assinatura.'));

  const clerkSignatureOnly = validateForFinalize(
    baseOperation({ clerkName: '', signatures: { requester: 'sig.png', clerk: 'sig-clerk.png' } }),
  );
  assert.deepEqual(clerkSignatureOnly, []);

  const siteMissing = validateForFinalize(
    baseOperation({ requesterMode: 'site', requesterName: '', requesterText: '', requesterSignature: null, signatures: {} }),
  );
  assert.ok(siteMissing.includes('Solicitante: falta a obra.'));
  const siteOk = validateForFinalize(
    baseOperation({ requesterMode: 'site', requesterName: '', requesterText: 'Obra Norte', requesterSignature: null, signatures: {} }),
  );
  assert.deepEqual(siteOk, []);
  assert.deepEqual(validateForFinalize(baseOperation({ authorizerName: '', signatures: { requester: 'sig.png' } })), []);

  const manifestMissing = validateForFinalize(
    baseOperation({
      type: 'manifest',
      requesterName: '',
      clerkName: '',
      originWarehouse: 'ALMOX CENTRAL',
      destinationWarehouse: 'OBRA NORTE',
      requesterMode: 'text',
    }),
  );
  assert.ok(manifestMissing.some((e) => e.startsWith('Preencha o nome:')));
});

test('C2 assinatura do solicitante não apaga o nome digitado', async () => {
  const db = createNodeDb();
  await migrate(db);
  const repo = new Repo(db);
  const store = createMemoryFileStore();
  const opId = await repo.createOperation('withdrawal', '2026-12-23');
  await repo.updateOperationFields(opId, {
    requesterMode: 'signature',
    requesterName: 'Maria Silva',
    requesterText: '',
    clerkName: 'Carlos Lima',
  });
  const sigPath = await saveOperationSignature(repo, store, opId, 'requester', SIGNATURE);
  const saved = await repo.getOperation(opId);
  assert.equal(saved?.requesterName, 'Maria Silva');
  assert.equal(saved?.requesterText, '');
  assert.equal(saved?.requesterSignature, sigPath);
  assert.equal(saved?.signatures.requester, sigPath);
});

test('C3 etiquetas de nome, modo obra e caixa de assinatura personalizada', () => {
  const sheet = parseWorkbook(LABEL_REQ).sheetNames[0];
  const oneItem = [
    {
      code: '76170400010',
      description: 'CAMISA AZUL',
      quantity: 2,
      unit: 'UN',
      costCenter: '29.10.38',
      application: 'REPOSIÇÃO',
      unitPrice: 10,
      warehouseName: 'ALMOX CENTRAL',
    },
  ];
  const person: LabelBuildContext = {
    ...sampleContext('2026-12-23'),
    items: oneItem,
    requesterMode: 'signature',
    requesterName: 'Maria Souza',
    requesterText: '',
    authorizerName: 'João Pereira',
    clerkName: 'Carlos Lima',
  };
  const personWb = parseWorkbook(fillTemplate(LABEL_REQ, person));
  assert.match(cellOf(personWb, sheet, 'A22'), /Nome legível:\s*Maria Souza/);
  assert.match(cellOf(personWb, sheet, 'H22'), /Nome legível:\s*João Pereira/);
  assert.match(cellOf(personWb, sheet, 'P22'), /Nome legível:\s*Carlos Lima/);
  assert.ok(!cellOf(personWb, sheet, 'A22').includes('{'));

  const site: LabelBuildContext = {
    ...person,
    requesterMode: 'site',
    requesterName: 'Obra Norte',
    requesterText: 'Obra Norte',
  };
  const siteWb = parseWorkbook(fillTemplate(LABEL_REQ, site));
  assert.equal(cellOf(siteWb, sheet, 'A21').trim(), 'Obra Norte');
  assert.equal(cellOf(siteWb, sheet, 'A22').trim(), 'Nome legível:');
  assert.match(cellOf(siteWb, sheet, 'H22'), /João Pereira/);

  const defaultBytes = fillTemplate(LABEL_REQ, { ...person, requesterSignature: SIGNATURE });
  const customBytes = fillTemplate(LABEL_REQ, {
    ...person,
    requesterSignature: SIGNATURE,
    signatureBoxes: { solicitante: { xPct: 20, yPct: 15, wPct: 45, hPct: 45 } },
  });
  validateXlsx(defaultBytes);
  validateXlsx(customBytes);
  const drawingOf = (bytes: Uint8Array) => {
    const files = unzipSync(bytes);
    const key = Object.keys(files).find((k) => /xl\/drawings\/drawing\d+\.xml$/.test(k));
    assert.ok(key, 'drawing xml presente');
    return strFromU8(files[key!]);
  };
  const extOf = (xml: string) => {
    const m = /<xdr:oneCellAnchor[\s\S]*?<xdr:ext cx="(\d+)" cy="(\d+)"/.exec(xml);
    assert.ok(m, 'ext da imagem presente');
    return { cx: Number(m![1]), cy: Number(m![2]) };
  };
  const defaultExt = extOf(drawingOf(defaultBytes));
  const customExt = extOf(drawingOf(customBytes));
  assert.ok(customExt.cx < defaultExt.cx);
  assert.ok(customExt.cy < defaultExt.cy);
});

test('normalização de caixas e parser de posições', () => {
  const box = normalizeSignatureBox({ xPct: 90, yPct: 95, wPct: 50, hPct: 40 });
  assert.equal(box.xPct, 50);
  assert.equal(box.yPct, 60);
  assert.equal(box.wPct, 50);
  assert.equal(box.hPct, 40);
  const parsed = parseSignatureBoxes(JSON.stringify({ solicitante: box, desconhecido: { xPct: 0, yPct: 0, wPct: 10, hPct: 10 } }));
  assert.deepEqual(parsed.solicitante, box);
  assert.ok(!Object.keys(parsed).includes('desconhecido'));
});
