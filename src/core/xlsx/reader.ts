import { unzipSync } from 'fflate';
import {
  attrOf,
  colToIndex,
  decodeXml,
  extractSharedStrings,
  extractTextRuns,
  parseRelationships,
  parseSheetEntries,
  resolveTarget,
} from './xml';

export interface SheetRow {
  rowNumber: number;
  cells: Record<number, string>;
}

export interface ParsedSheet {
  name: string;
  rows: SheetRow[];
}

export interface ParsedWorkbook {
  sheetNames: string[];
  sheets: Record<string, ParsedSheet>;
}

const textDecoder = new TextDecoder('utf-8');

function readText(files: Record<string, Uint8Array>, path: string): string | null {
  const data = files[path];
  if (!data) return null;
  return textDecoder.decode(data);
}

const RE_V = /<v\b[^>]*>([\s\S]*?)<\/v>/;

function fastAttr(attrs: string, name: string): string | null {
  const i = attrs.indexOf(` ${name}="`);
  if (i !== -1) {
    const start = i + name.length + 3;
    const end = attrs.indexOf('"', start);
    if (end !== -1) return attrs.slice(start, end);
  }
  return attrOf(attrs, name);
}

function cellText(attrs: string, inner: string, shared: string[]): string {
  const t = fastAttr(attrs, 't');
  if (t === 'inlineStr') {
    return extractTextRuns(inner);
  }
  const vm = RE_V.exec(inner);
  const raw = vm ? decodeXml(vm[1]) : '';
  if (t === 's') {
    const idx = parseInt(raw, 10);
    return Number.isFinite(idx) ? shared[idx] ?? '' : '';
  }
  if (t === 'str') {
    if (raw !== '') return raw;
    return extractTextRuns(inner);
  }
  if (t === 'b') return raw === '1' ? 'VERDADEIRO' : 'FALSO';
  return raw;
}

export function parseSheetXml(xml: string, shared: string[]): SheetRow[] {
  const rows: SheetRow[] = [];
  const rowRe = /<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g;
  const cellRe = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g;
  let rm: RegExpExecArray | null;
  while ((rm = rowRe.exec(xml))) {
    const rowAttrs = rm[1];
    const rowInner = rm[2];
    if (!rowInner) continue;
    const rowNumber = Number(fastAttr(rowAttrs, 'r') ?? '0');
    const cells: Record<number, string> = {};
    let hasContent = false;
    let cm: RegExpExecArray | null;
    cellRe.lastIndex = 0;
    while ((cm = cellRe.exec(rowInner))) {
      const ref = fastAttr(cm[1], 'r');
      if (!ref) continue;
      const colIdx = colToIndex(ref.replace(/\d+/g, ''));
      const text = cellText(cm[1], cm[2] ?? '', shared);
      if (text !== '') {
        cells[colIdx] = text;
        hasContent = true;
      }
    }
    if (hasContent) rows.push({ rowNumber, cells });
  }
  return rows;
}

export function parseWorkbook(data: Uint8Array): ParsedWorkbook {
  const files = unzipSync(data);
  const workbookXml = readText(files, 'xl/workbook.xml');
  if (!workbookXml) throw new Error('Arquivo Excel inválido: xl/workbook.xml ausente');
  const relsXml = readText(files, 'xl/_rels/workbook.xml.rels') ?? '';
  const rels = parseRelationships(relsXml);
  const relById = new Map(rels.map((r) => [r.id, r]));
  const sharedXml = readText(files, 'xl/sharedStrings.xml');
  const shared = sharedXml ? extractSharedStrings(sharedXml) : [];
  const entries = parseSheetEntries(workbookXml);
  const result: ParsedWorkbook = { sheetNames: [], sheets: {} };
  for (const entry of entries) {
    const rel = relById.get(entry.relId);
    if (!rel) continue;
    const path = resolveTarget('xl', rel.target);
    const xml = readText(files, path);
    if (!xml) continue;
    result.sheetNames.push(entry.name);
    result.sheets[entry.name] = { name: entry.name, rows: parseSheetXml(xml, shared) };
  }
  return result;
}

export function rowsToMatrix(rows: SheetRow[], maxCols?: number): string[][] {
  const width = maxCols ?? rows.reduce((max, r) => Math.max(max, ...Object.keys(r.cells).map((k) => Number(k) + 1)), 0);
  return rows.map((r) => {
    const arr = new Array<string>(width).fill('');
    for (const [k, v] of Object.entries(r.cells)) {
      const i = Number(k);
      if (i < width) arr[i] = v;
    }
    return arr;
  });
}
