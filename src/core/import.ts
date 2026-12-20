import type { ParsedWorkbook, SheetRow } from './xlsx/reader';
import { parseDecimal, roundTo } from './format';
import type { ImportKind, ImportMapping } from './types';

type FieldKey = 'code' | 'description' | 'quantity' | 'warehouse' | 'unit' | 'price';

const SYNONYMS: Record<ImportKind, Record<FieldKey, string[]>> = {
  stock: {
    code: ['codigo', 'cod', 'cod item', 'codigo do item', 'cod material', 'codigo do material', 'sku', 'cod produto', 'codigo produto'],
    description: ['descricao', 'desc', 'descritivo', 'descricao do material', 'descricao do produto', 'produto', 'item', 'nome'],
    quantity: ['quantidade', 'qtd', 'qtde', 'qt', 'saldo', 'estoque', 'saldo atual', 'qtd estoque', 'quantidade em estoque', 'estoque atual', 'saldo em estoque', 'qtd disponivel'],
    warehouse: ['deposito', 'local', 'armazem', 'local de armazenamento', 'storage location', 'sloc', 'deposito destino'],
    unit: ['unidade', 'un', 'und', 'unid', 'unidade de medida', 'um', 'unidade medida', 'unidade basica'],
    price: ['preco', 'preco unitario', 'valor', 'valor unitario', 'preco medio', 'preco por unidade'],
  },
  sap: {
    code: ['material', 'codigo', 'cod', 'cod material', 'codigo do material', 'sku', 'cod item'],
    description: ['descricao', 'desc', 'descritivo', 'texto breve', 'texto breve de material', 'descricao do material', 'descricao pt', 'produto', 'nome'],
    quantity: ['quantidade', 'qtd', 'qtde', 'saldo', 'estoque'],
    warehouse: ['deposito', 'local', 'armazem', 'centro'],
    unit: ['unidade', 'un', 'und', 'unid', 'unidade de medida', 'unidade basica', 'um'],
    price: ['preco', 'preco unitario', 'valor', 'valor unitario', 'preco medio', 'preco liq', 'pr unitario', 'preco por unidade'],
  },
};

function normHeader(s: string): string {
  return (s ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function scoreHeader(header: string, synonyms: string[]): number {
  const h = normHeader(header);
  if (!h) return 0;
  let best = 0;
  for (const syn of synonyms) {
    if (h === syn) best = Math.max(best, 100);
    else if (h.startsWith(syn + ' ') || h.endsWith(' ' + syn)) best = Math.max(best, 82);
    else if (h.includes(syn)) best = Math.max(best, 60 + Math.min(20, syn.length));
  }
  return best;
}

export function headerLabels(rows: SheetRow[], headerRow: number): string[] {
  const row = rows.find((r) => r.rowNumber === headerRow);
  if (!row) return [];
  const maxCol = Object.keys(row.cells).reduce((m, k) => Math.max(m, Number(k)), -1);
  const labels: string[] = [];
  for (let c = 0; c <= maxCol; c++) labels.push((row.cells[c] ?? '').trim());
  return labels;
}

export function suggestMapping(headers: string[], kind: ImportKind): { mapping: Partial<ImportMapping>; matched: FieldKey[] } {
  const fields: FieldKey[] = kind === 'stock' ? ['code', 'description', 'quantity', 'warehouse', 'unit'] : ['code', 'description', 'price', 'unit'];
  const used = new Set<number>();
  const mapping: Partial<ImportMapping> = {};
  const matched: FieldKey[] = [];
  for (const field of fields) {
    let bestCol = -1;
    let bestScore = 0;
    headers.forEach((h, idx) => {
      if (used.has(idx)) return;
      const score = scoreHeader(h, SYNONYMS[kind][field]);
      if (score > bestScore) {
        bestScore = score;
        bestCol = idx;
      }
    });
    if (bestCol >= 0) {
      (mapping as Record<string, number>)[field] = bestCol;
      used.add(bestCol);
      matched.push(field);
    }
  }
  return { mapping, matched };
}

export function mappingIssues(mapping: Partial<ImportMapping>, kind: ImportKind): string[] {
  const issues: string[] = [];
  const need: { key: FieldKey; label: string }[] =
    kind === 'stock'
      ? [
          { key: 'code', label: 'Código' },
          { key: 'description', label: 'Descrição' },
          { key: 'quantity', label: 'Quantidade' },
          { key: 'warehouse', label: 'Depósito' },
        ]
      : [
          { key: 'code', label: 'Código' },
          { key: 'description', label: 'Descrição' },
        ];
  for (const n of need) {
    const v = (mapping as Record<string, number | null | undefined>)[n.key];
    if (v === null || v === undefined || v < 0) issues.push(`Mapeie a coluna de ${n.label}.`);
  }
  if (kind === 'sap') {
    const price = mapping.price;
    if (price === null || price === undefined) {
      issues.push('Mapeie a coluna de preço (recomendado para o romaneio).');
    }
  }
  return issues;
}

function cellOf(row: SheetRow, col: number | null | undefined): string {
  if (col === null || col === undefined || col < 0) return '';
  return (row.cells[col] ?? '').trim();
}

export interface StockRow {
  code: string;
  description: string;
  quantity: number;
  unit: string;
  warehouseName: string;
}

export interface SapRow {
  code: string;
  description: string;
  unitPrice: number | null;
  unit: string;
}

export function extractStockRows(workbook: ParsedWorkbook, mapping: ImportMapping): { rows: StockRow[]; skipped: number } {
  const sheet = workbook.sheets[mapping.sheetName];
  if (!sheet) throw new Error(`Aba "${mapping.sheetName}" não encontrada no arquivo`);
  const rows: StockRow[] = [];
  let skipped = 0;
  for (const r of sheet.rows) {
    if (r.rowNumber <= mapping.headerRow) continue;
    const code = cellOf(r, mapping.code);
    const description = cellOf(r, mapping.description);
    const qtyRaw = cellOf(r, mapping.quantity);
    const wh = cellOf(r, mapping.warehouse);
    const unit = cellOf(r, mapping.unit);
    if (!code && !description && !qtyRaw && !wh) continue;
    if (!code || !description || !qtyRaw || !wh) {
      skipped++;
      continue;
    }
    const qty = parseDecimal(qtyRaw);
    if (qty === null) {
      skipped++;
      continue;
    }
    rows.push({
      code,
      description,
      quantity: roundTo(qty, 6),
      unit,
      warehouseName: wh,
    });
  }
  return { rows, skipped };
}

export function extractSapRows(workbook: ParsedWorkbook, mapping: ImportMapping): { rows: SapRow[]; skipped: number } {
  const sheet = workbook.sheets[mapping.sheetName];
  if (!sheet) throw new Error(`Aba "${mapping.sheetName}" não encontrada no arquivo`);
  const rows: SapRow[] = [];
  let skipped = 0;
  for (const r of sheet.rows) {
    if (r.rowNumber <= mapping.headerRow) continue;
    const code = cellOf(r, mapping.code);
    const description = cellOf(r, mapping.description);
    const priceRaw = cellOf(r, mapping.price);
    const unit = cellOf(r, mapping.unit);
    if (!code && !description && !priceRaw && !unit) continue;
    if (!code || !description) {
      skipped++;
      continue;
    }
    const price = priceRaw ? parseDecimal(priceRaw) : null;
    rows.push({
      code,
      description,
      unitPrice: price !== null && price >= 0 ? roundTo(price, 2) : null,
      unit,
    });
  }
  return { rows, skipped };
}

export function previewStockRows(workbook: ParsedWorkbook, mapping: ImportMapping, limit = 5): { rows: StockRow[]; skipped: number } {
  const sheet = workbook.sheets[mapping.sheetName];
  if (!sheet) return { rows: [], skipped: 0 };
  const filtered: ParsedWorkbook = {
    sheetNames: workbook.sheetNames,
    sheets: {
      [mapping.sheetName]: {
        name: mapping.sheetName,
        rows: sheet.rows.filter((r) => r.rowNumber <= mapping.headerRow).concat(
          sheet.rows.filter((r) => r.rowNumber > mapping.headerRow).slice(0, Math.max(limit * 3, 15)),
        ),
      },
    },
  };
  const res = extractStockRows(filtered, mapping);
  return { rows: res.rows.slice(0, limit), skipped: res.skipped };
}

export function previewSapRows(workbook: ParsedWorkbook, mapping: ImportMapping, limit = 5): { rows: SapRow[]; skipped: number } {
  const sheet = workbook.sheets[mapping.sheetName];
  if (!sheet) return { rows: [], skipped: 0 };
  const filtered: ParsedWorkbook = {
    sheetNames: workbook.sheetNames,
    sheets: {
      [mapping.sheetName]: {
        name: mapping.sheetName,
        rows: sheet.rows.filter((r) => r.rowNumber <= mapping.headerRow).concat(
          sheet.rows.filter((r) => r.rowNumber > mapping.headerRow).slice(0, Math.max(limit * 3, 15)),
        ),
      },
    },
  };
  const res = extractSapRows(filtered, mapping);
  return { rows: res.rows.slice(0, limit), skipped: res.skipped };
}
