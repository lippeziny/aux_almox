import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { unzipSync, zipSync, strToU8, strFromU8 } from 'fflate';
import { parseWorkbook } from '../src/core/xlsx/reader';
import { generateManifest, generateRequisition, MANIFEST_MAPPING, REQUISITION_MAPPING } from '../src/core/xlsx/templates';

const ROOT = path.resolve(__dirname, '..');
const ROMANEIO = fs.readFileSync(path.join(ROOT, 'assets/modelos/romaneio_fora_de_estoque_FOR-ALM-012.xlsx'));
const REQUISICAO = fs.readFileSync(path.join(ROOT, 'assets/modelos/requisicao_interna.xlsx'));
const SIGNATURE = new Uint8Array(fs.readFileSync(path.join(ROOT, 'tests/fixtures/signature.png')));
const OUT = '/tmp/spike-output';
fs.mkdirSync(OUT, { recursive: true });

function buildStockWorkbook(rows: number, mode: 'inline' | 'shared' = 'inline'): Uint8Array {
  const ws = (n: number) => Array.from({ length: n }, (_, i) => i);
  void ws;
  const shared: string[] = [];
  const sharedIndex = new Map<string, number>();
  const idx = (s: string) => {
    let i = sharedIndex.get(s);
    if (i === undefined) {
      i = shared.length;
      shared.push(s);
      sharedIndex.set(s, i);
    }
    return i;
  };
  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
  const parts: string[] = [];
  parts.push('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>');
  parts.push('<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>');
  parts.push('<row r="1"><c r="A1" t="inlineStr"><is><t>Codigo</t></is></c><c r="B1" t="inlineStr"><is><t>Descricao</t></is></c><c r="C1" t="inlineStr"><is><t>Qtd</t></is></c><c r="D1" t="inlineStr"><is><t>Deposito</t></is></c><c r="E1" t="inlineStr"><is><t>Unidade</t></is></c><c r="F1" t="inlineStr"><is><t>Preco</t></is></c></row>');
  for (let r = 0; r < rows; r++) {
    const row = r + 2;
    const code = String(100000 + r).padStart(8, '0');
    const desc = `Parafuso sextavado M${r % 12} aço inox ${r % 97} ${r % 5 === 0 ? 'com porca' : 'avulso'}`;
    const wh = r % 3 === 0 ? 'ALMOX CENTRAL' : r % 3 === 1 ? 'OFICINA' : 'OBRA NORTE';
    const qty = String(((r * 37) % 1000) / 4);
    const unit = r % 2 === 0 ? 'UN' : 'KG';
    const price = (((r * 13) % 900) / 10 + 0.5).toFixed(2);
    if (mode === 'inline') {
      parts.push(
        `<row r="${row}"><c r="A${row}" t="inlineStr"><is><t>${esc(code)}</t></is></c>` +
          `<c r="B${row}" t="inlineStr"><is><t>${esc(desc)}</t></is></c>` +
          `<c r="C${row}"><v>${qty}</v></c>` +
          `<c r="D${row}" t="inlineStr"><is><t>${esc(wh)}</t></is></c>` +
          `<c r="E${row}" t="inlineStr"><is><t>${unit}</t></is></c>` +
          `<c r="F${row}"><v>${price}</v></c></row>`,
      );
    } else {
      parts.push(
        `<row r="${row}"><c r="A${row}" t="s"><v>${idx(code)}</v></c>` +
          `<c r="B${row}" t="s"><v>${idx(desc)}</v></c>` +
          `<c r="C${row}"><v>${qty}</v></c>` +
          `<c r="D${row}" t="s"><v>${idx(wh)}</v></c>` +
          `<c r="E${row}" t="s"><v>${idx(unit)}</v></c>` +
          `<c r="F${row}"><v>${price}</v></c></row>`,
      );
    }
  }
  parts.push('</sheetData></worksheet>');
  const files: Record<string, Uint8Array> = {
    '[Content_Types].xml': strToU8(
      '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>',
    ),
    '_rels/.rels': strToU8(
      '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>',
    ),
    'xl/workbook.xml': strToU8(
      '<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Estoque" sheetId="1" r:id="rId1"/></sheets></workbook>',
    ),
    'xl/_rels/workbook.xml.rels': strToU8(
      '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>',
    ),
    'xl/worksheets/sheet1.xml': strToU8(parts.join('')),
  };
  if (mode === 'shared') {
    const sst = shared.map((s) => `<si><t>${esc(s)}</t></si>`).join('');
    files['xl/sharedStrings.xml'] = strToU8(
      `<?xml version="1.0" encoding="UTF-8"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="${shared.length}" uniqueCount="${shared.length}">${sst}</sst>`,
    );
  }
  return zipSync(files, { level: 1 });
}

test('T1(a) importa planilha de 20 mil linhas sem travar', () => {
  const bytes = buildStockWorkbook(20000);
  const t0 = performance.now();
  const wb = parseWorkbook(bytes);
  const elapsed = performance.now() - t0;
  const rows = wb.sheets['Estoque'].rows;
  console.log(`  parse 20k inline: ${elapsed.toFixed(0)} ms, ${rows.length} linhas, ${(bytes.length / 1024).toFixed(0)} KB`);
  assert.equal(wb.sheetNames[0], 'Estoque');
  assert.equal(rows.length, 20001);
  assert.equal(rows[1].rowNumber, 2);
  assert.equal(rows[1].cells[0], '00100000');
  assert.match(rows[1].cells[1], /^Parafuso/);
  assert.ok(elapsed < 1500, `demorou ${elapsed}ms`);
  fs.writeFileSync(path.join(OUT, 'estoque_20k.xlsx'), bytes);
});

test('T1(a) importa 20 mil linhas com sharedStrings e preserva zeros à esquerda', () => {
  const bytes = buildStockWorkbook(20000, 'shared');
  const t0 = performance.now();
  const wb = parseWorkbook(bytes);
  const elapsed = performance.now() - t0;
  const rows = wb.sheets['Estoque'].rows;
  console.log(`  parse 20k sharedStrings: ${elapsed.toFixed(0)} ms`);
  assert.equal(rows.length, 20001);
  assert.equal(rows[1].cells[0], '00100000');
  assert.equal(rows[20000].cells[0], '00119999');
  assert.ok(elapsed < 1500, `demorou ${elapsed}ms`);
});

test('T1(b) romaneio real: 32 itens, 2 páginas, assinaturas e formatação preservada', () => {
  const items = Array.from({ length: 32 }, (_, i) => ({
    description: `Item de teste ${i + 1} <&> "aspas"`,
    quantity: (i + 1) * 1.5,
    unit: i % 2 === 0 ? 'UN' : 'KG',
    unitPrice: 10 + i * 0.25,
  }));
  const doc = generateManifest(ROMANEIO, {
    issueWarehouse: 'ALMOX CENTRAL',
    destinationWarehouse: 'OBRA NORTE',
    date: '2026-12-20',
    pickupDate: '2026-12-21',
    items,
    deliveredBy: 'Maria Souza',
    receivedBy: 'João Pereira',
    deliveredBySignature: SIGNATURE,
    receivedBySignature: SIGNATURE,
  });
  assert.equal(doc.pages, 2);
  fs.writeFileSync(path.join(OUT, 'romaneio_32_itens.xlsx'), doc.bytes);

  const wb = parseWorkbook(doc.bytes);
  assert.deepEqual(wb.sheetNames, ['Romaneio', 'Legenda', 'Romaneio 2']);
  const p1 = wb.sheets['Romaneio'].rows;
  const p2 = wb.sheets['Romaneio 2'].rows;
  const cell = (rows: typeof p1, row: number, col: number) => rows.find((r) => r.rowNumber === row)?.cells[col] ?? '';

  assert.equal(cell(p1, 4, 0), ' DEPÓSITO EMISSOR:  ALMOX CENTRAL');
  assert.equal(cell(p1, 4, 2), ' DEPÓSITO DESTINO:  OBRA NORTE');
  assert.equal(cell(p1, 4, 5), ' DATA:  20/12/2026');
  assert.equal(cell(p1, 3, 5), '1 de 2');
  assert.equal(cell(p1, 6, 0), '1');
  assert.equal(cell(p1, 6, 1), 'Item de teste 1 <&> "aspas"');
  assert.equal(cell(p1, 6, 2), '1.5');
  assert.equal(cell(p1, 6, 3), 'UN');
  assert.equal(cell(p1, 6, 4), '10');
  assert.equal(cell(p1, 35, 0), '30');
  assert.equal(cell(p1, 35, 1), 'Item de teste 30 <&> "aspas"');
  assert.equal(cell(p1, 40, 0), ' ENTREGUE POR:  Maria Souza');
  assert.equal(cell(p1, 42, 0), ' RETIRADOR POR:  João Pereira');
  assert.equal(cell(p1, 41, 4), '21/12/2026');

  assert.equal(cell(p2, 3, 5), '2 de 2');
  assert.equal(cell(p2, 6, 0), '31');
  assert.equal(cell(p2, 6, 1), 'Item de teste 31 <&> "aspas"');
  assert.equal(cell(p2, 7, 0), '32');
  assert.equal(cell(p2, 7, 1), 'Item de teste 32 <&> "aspas"');
  assert.equal(cell(p2, 8, 1), '');
  assert.equal(cell(p2, 35, 0), '60');

  const files = unzipSync(doc.bytes);
  const tpl = unzipSync(new Uint8Array(ROMANEIO));
  assert.deepEqual(files['xl/styles.xml'], tpl['xl/styles.xml'], 'styles.xml idêntico ao modelo');
  const s1 = strFromU8(files['xl/worksheets/sheet1.xml']);
  assert.match(s1, /<mergeCells count="13">/);
  assert.match(s1, /<mergeCell ref="A39:B39"\/>/);
  assert.match(s1, /<pageSetup orientation="portrait" paperSize="9" fitToHeight="1" fitToWidth="1"\/>/);
  assert.match(s1, /<drawing r:id="rId1"\/>/);
  assert.match(s1, /<f>SUM\(F6:F35\)<\/f><v>/);
  assert.match(s1, /<f>C6\*E6<\/f><v>15<\/v>/);

  assert.ok(files['xl/drawings/drawing1.xml']);
  assert.ok(files['xl/drawings/drawing2.xml']);
  assert.ok(files['xl/media/image1.png']);
  assert.deepEqual(files['xl/media/image1.png'], SIGNATURE);
  const d1 = strFromU8(files['xl/drawings/drawing1.xml']);
  assert.match(d1, /<xdr:from><xdr:col>0<\/xdr:col><xdr:colOff>0<\/xdr:colOff><xdr:row>38<\/xdr:row>/);
  assert.match(d1, /<xdr:to><xdr:col>2<\/xdr:col><xdr:colOff>0<\/xdr:colOff><xdr:row>39<\/xdr:row>/);
  assert.match(d1, /<xdr:from><xdr:col>0<\/xdr:col><xdr:colOff>0<\/xdr:colOff><xdr:row>40<\/xdr:row>/);
  const ct = strFromU8(files['[Content_Types].xml']);
  assert.match(ct, /Extension="png"/);
  assert.match(ct, /drawing\+xml/);
  const wbx = strFromU8(files['xl/workbook.xml']);
  assert.match(wbx, /name="Romaneio 2"/);
  assert.match(wbx, /_xlnm.Print_Area" localSheetId="2">'Romaneio 2'!\$A\$1:\$F\$43/);
  const rels = strFromU8(files['xl/_rels/workbook.xml.rels']);
  assert.match(rels, /Target="\/xl\/worksheets\/sheet3.xml"/);
  assert.ok(files['xl/worksheets/_rels/sheet3.xml.rels']);
});

test('T1(b) requisição real: 45 itens, 3 páginas, 3 assinaturas e células [confirmar] intactas', () => {
  const items = Array.from({ length: 45 }, (_, i) => ({
    quantity: i + 1,
    unit: 'UN',
    code: String(i + 1).padStart(6, '0'),
    description: `Material ${i + 1}`,
    costCenter: 'CC-100',
    application: i === 20 ? '' : 'Manutenção',
  }));
  const doc = generateRequisition(REQUISICAO, {
    date: '2026-12-20',
    items,
    requester: 'Ana Lima',
    authorizer: 'Carlos Reis',
    clerk: 'Pedro Alves',
    requesterSignature: SIGNATURE,
    authorizerSignature: SIGNATURE,
    clerkSignature: SIGNATURE,
  });
  assert.equal(doc.pages, 3);
  fs.writeFileSync(path.join(OUT, 'requisicao_45_itens.xlsx'), doc.bytes);

  const wb = parseWorkbook(doc.bytes);
  assert.deepEqual(wb.sheetNames, ['Requisição interna', 'Legenda', 'Requisição interna 2', 'Requisição interna 3']);
  const p1 = wb.sheets['Requisição interna'].rows;
  const p2 = wb.sheets['Requisição interna 2'].rows;
  const p3 = wb.sheets['Requisição interna 3'].rows;
  const cell = (rows: typeof p1, row: number, col: number) => rows.find((r) => r.rowNumber === row)?.cells[col] ?? '';

  assert.equal(cell(p1, 1, 4), ' DATA:  20/12/2026');
  assert.equal(cell(p1, 4, 2), '[confirmar]');
  assert.equal(cell(p1, 4, 3), '[confirmar]');
  assert.equal(cell(p1, 4, 4), '[confirmar]');
  assert.equal(cell(p1, 6, 0), '1');
  assert.equal(cell(p1, 6, 1), 'UN');
  assert.equal(cell(p1, 6, 2), '000001');
  assert.equal(cell(p1, 6, 3), 'Material 1');
  assert.equal(cell(p1, 6, 4), 'CC-100');
  assert.equal(cell(p1, 6, 5), 'Manutenção');
  assert.equal(cell(p1, 25, 3), 'Material 20');
  assert.equal(cell(p1, 28, 0), '  Nome legível:  Ana Lima');
  assert.equal(cell(p1, 28, 3), '  Nome legível:  Carlos Reis');
  assert.equal(cell(p1, 28, 4), '  Nome legível:  Pedro Alves');

  assert.equal(cell(p2, 6, 0), '21');
  assert.equal(cell(p2, 6, 2), '000021');
  assert.equal(cell(p2, 6, 5), '');
  assert.equal(cell(p2, 25, 3), 'Material 40');
  assert.equal(cell(p3, 6, 0), '41');
  assert.equal(cell(p3, 6, 3), 'Material 41');
  assert.equal(cell(p3, 10, 3), 'Material 45');
  assert.equal(cell(p3, 11, 3), '');

  const files = unzipSync(doc.bytes);
  const tpl = unzipSync(new Uint8Array(REQUISICAO));
  assert.deepEqual(files['xl/styles.xml'], tpl['xl/styles.xml']);
  const s1 = strFromU8(files['xl/worksheets/sheet1.xml']);
  assert.match(s1, /<mergeCells count="11">/);
  assert.match(s1, /<pageSetup orientation="landscape"/);
  assert.match(s1, /<drawing r:id="rId1"\/>/);
  const d1 = strFromU8(files['xl/drawings/drawing1.xml']);
  assert.match(d1, /<xdr:from><xdr:col>0<\/xdr:col><xdr:colOff>0<\/xdr:colOff><xdr:row>26<\/xdr:row><xdr:rowOff>0<\/xdr:rowOff><\/xdr:from><xdr:to><xdr:col>3<\/xdr:col>/);
  assert.match(d1, /<xdr:from><xdr:col>3<\/xdr:col><xdr:colOff>0<\/xdr:colOff><xdr:row>26<\/xdr:row><xdr:rowOff>0<\/xdr:rowOff><\/xdr:from><xdr:to><xdr:col>4<\/xdr:col>/);
  assert.match(d1, /<xdr:from><xdr:col>4<\/xdr:col><xdr:colOff>0<\/xdr:colOff><xdr:row>26<\/xdr:row><xdr:rowOff>0<\/xdr:rowOff><\/xdr:from><xdr:to><xdr:col>6<\/xdr:col>/);
  assert.ok(files['xl/media/image9.png'], '3 páginas × 3 assinaturas = 9 imagens');
  assert.ok(files['xl/worksheets/sheet4.xml']);
  assert.ok(files['xl/drawings/drawing3.xml']);
});

test('T1(b) sem assinatura não cria drawing e página única funciona', () => {
  const doc = generateManifest(ROMANEIO, {
    issueWarehouse: 'A',
    destinationWarehouse: 'B',
    date: '2026-01-05',
    items: [{ description: 'Único', quantity: 1, unit: 'UN', unitPrice: 2 }],
    deliveredBy: 'X',
    receivedBy: 'Y',
  });
  assert.equal(doc.pages, 1);
  const files = unzipSync(doc.bytes);
  assert.equal(Object.keys(files).filter((k) => k.includes('drawing')).length, 0);
  const wb = parseWorkbook(doc.bytes);
  const rows = wb.sheets['Romaneio'].rows;
  assert.equal(rows.find((r) => r.rowNumber === 3)?.cells[5], '1 de 1');
  assert.equal(MANIFEST_MAPPING.rowsPerPage, 30);
  assert.equal(REQUISITION_MAPPING.rowsPerPage, 20);
});
