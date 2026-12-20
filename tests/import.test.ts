import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { openWorkbook, parseWorkbook, type SheetRow } from '../src/core/xlsx/reader';
import {
  extractSapRows,
  extractStockRows,
  previewSapRows,
  previewStockRows,
  suggestMapping,
} from '../src/core/import';
import type { ImportMapping } from '../src/core/types';

test('leitor preguiçoso lê abas sob demanda e devolve as mesmas linhas', async () => {
  const file = path.join(process.cwd(), 'assets', 'modelos', 'requisicao_interna.xlsx');
  const bytes = new Uint8Array(readFileSync(file));
  const reader = openWorkbook(bytes);
  assert.deepEqual(reader.sheetNames, ['Requisição interna', 'Legenda']);
  const progress: number[] = [];
  const rows = await reader.loadSheet('Requisição interna', (ratio) => progress.push(ratio));
  const legacy = parseWorkbook(bytes);
  assert.deepEqual(rows, legacy.sheets['Requisição interna'].rows);
  assert.ok(progress.length >= 1);
  assert.equal(progress[progress.length - 1], 1);
  assert.equal(await reader.loadSheet('Requisição interna'), rows);
  assert.deepEqual(await reader.loadSheet('Legenda'), legacy.sheets['Legenda'].rows);
  await assert.rejects(() => reader.loadSheet('Não existe'), /não encontrada/);
  assert.throws(() => openWorkbook(new Uint8Array([1, 2, 3])), /invalid zip|inválido/);
});

test('sugestão de colunas reconhece os cabeçalhos reais de ESTOQUE e BASE SAP', () => {
  const stockHeaders = [
    'Item', 'Descricao', 'GrupoEstoque', 'Un', 'Depósito', 'Filial', 'Empresa', 'CNPJ',
    'CodFamilia', 'Familia', 'EmEstoque', 'Confirmado', 'Pedido', 'Médio', 'Valor Total',
  ];
  const stock = suggestMapping(stockHeaders, 'stock');
  assert.deepEqual(stock.mapping, { code: 0, description: 1, quantity: 10, warehouse: 4, unit: 3 });
  assert.deepEqual(stock.matched, ['code', 'description', 'quantity', 'warehouse', 'unit']);

  const sapHeaders = [
    'Nº do item', 'Descrição do item', 'Unidade de medida de compra', 'Em estoque', 'Ativo',
    'SX_NaturezaDespesa', 'Data de atualização', 'Sla Compras', 'Ativo desde',
    'Método de planejamento', 'Código NCM', 'Último preço de compra',
  ];
  const sap = suggestMapping(sapHeaders, 'sap');
  assert.deepEqual(sap.mapping, { code: 0, description: 1, price: 11, unit: 2 });
  assert.deepEqual(sap.matched, ['code', 'description', 'price', 'unit']);
});

test('prévia e extração leem linhas por aba, preservam zeros e ignoram linhas inválidas', () => {
  const rows: SheetRow[] = [
    { rowNumber: 1, cells: { 0: 'Item', 1: 'Descricao', 3: 'Un', 4: 'Depósito', 10: 'EmEstoque' } },
    { rowNumber: 2, cells: { 0: '000123', 1: 'PARAFUSO', 3: 'UN', 4: 'ALMOX', 10: '5' } },
    { rowNumber: 3, cells: { 0: '', 1: 'SEM CODIGO', 3: 'UN', 4: 'ALMOX', 10: '1' } },
    { rowNumber: 4, cells: { 0: '000124', 1: 'PORCA', 3: 'UN', 4: 'ALMOX', 10: '2,5' } },
  ];
  const stockMapping: ImportMapping = {
    sheetName: 'ESTOQUE',
    headerRow: 1,
    code: 0,
    description: 1,
    unit: 3,
    warehouse: 4,
    quantity: 10,
  };
  const preview = previewStockRows(rows, stockMapping, 5);
  assert.equal(preview.rows.length, 2);
  assert.equal(preview.skipped, 1);
  assert.equal(preview.rows[0].code, '000123');
  assert.equal(preview.rows[0].warehouseName, 'ALMOX');
  const stock = extractStockRows(rows, stockMapping);
  assert.equal(stock.rows.length, 2);
  assert.equal(stock.skipped, 1);
  assert.equal(stock.rows[1].quantity, 2.5);

  const sapRows: SheetRow[] = [
    { rowNumber: 1, cells: { 0: 'Nº do item', 1: 'Descrição do item', 2: 'Unidade', 11: 'Último preço' } },
    { rowNumber: 2, cells: { 0: '76130201640', 1: 'REPARO', 2: 'UN', 11: '98.344' } },
    { rowNumber: 3, cells: { 0: '0', 1: 'MOLA' } },
  ];
  const sapMapping: ImportMapping = {
    sheetName: 'BASE SAP',
    headerRow: 1,
    code: 0,
    description: 1,
    price: 11,
    unit: 2,
    quantity: null,
    warehouse: null,
  };
  const sapPreview = previewSapRows(sapRows, sapMapping, 5);
  assert.equal(sapPreview.rows.length, 2);
  assert.equal(sapPreview.rows[0].unitPrice, 98.34);
  assert.equal(sapPreview.rows[1].code, '0');
  assert.equal(sapPreview.rows[1].unitPrice, null);
  const sap = extractSapRows(sapRows, sapMapping);
  assert.equal(sap.rows.length, 2);
  assert.equal(sap.skipped, 0);
});
