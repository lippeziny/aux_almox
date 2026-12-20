import { unzipSync } from 'fflate';
import {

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

export interface WorkbookReader {
  sheetNames: string[];
  loadSheet(name: string, onProgress?: (ratio: number) => void): Promise<SheetRow[]>;
}

const textDecoder = new TextDecoder('utf-8');

function readText(files: Record<string, Uint8Array>, path: string): string | null {
  const data = files[path];
  if (!data) return null;
  return textDecoder.decode(data);
}

interface ParseCursor {
  pos: number;
  rows: SheetRow[];
}

function isTagChar(c: number): boolean {
  return c === 62 || c === 32 || c === 47 || c === 9 || c === 10 || c === 13;
}

function attrOfTag(tag: string, name: string): string | null {
  const needle = ` ${name}="`;
  const i = tag.indexOf(needle);
  if (i === -1) return null;
  const start = i + needle.length;
  const end = tag.indexOf('"', start);
  return end === -1 ? null : tag.slice(start, end);
}

function rowNumberFromTag(tag: string): number {
  const needle = ' r="';
  const i = tag.indexOf(needle);
  if (i === -1) return 0;
  let j = i + needle.length;
  let n = 0;
  let digits = 0;
  while (j < tag.length) {
    const c = tag.charCodeAt(j);
    if (c < 48 || c > 57) break;
    n = n * 10 + (c - 48);
    j++;
    digits++;
  }
  return digits > 0 ? n : 0;
}

function colFromRef(ref: string): number {
  let n = 0;
  let i = 0;
  while (i < ref.length) {
    const c = ref.charCodeAt(i);
    if (c >= 65 && c <= 90) n = n * 26 + (c - 64);
    else if (c >= 97 && c <= 122) n = n * 26 + (c - 96);
    else break;
    i++;
  }
  return n - 1;
}

function cellValue(xml: string, attrs: string, innerStart: number, innerEnd: number, shared: string[]): string {
  const t = attrOfTag(attrs, 't');
  if (t === 'inlineStr') {
    return extractTextRuns(xml.slice(innerStart, innerEnd));
  }
  const vStart = xml.indexOf('<v', innerStart);
  if (vStart !== -1 && vStart < innerEnd && isTagChar(xml.charCodeAt(vStart + 2))) {
    const gt = xml.indexOf('>', vStart + 2);
    if (gt !== -1 && gt < innerEnd) {
      const close = xml.indexOf('</v>', gt + 1);
      if (close !== -1 && close <= innerEnd) {
        let raw = xml.slice(gt + 1, close);
        if (raw.indexOf('&') !== -1) raw = decodeXml(raw);
        if (t === 's') {
          const idx = parseInt(raw, 10);
          return Number.isFinite(idx) ? shared[idx] ?? '' : '';
        }
        if (t === 'b') return raw === '1' ? 'VERDADEIRO' : 'FALSO';
        if (t === 'str' && raw === '') return extractTextRuns(xml.slice(innerStart, innerEnd));
        return raw;
      }
    }
  }
  if (t === 'str') return extractTextRuns(xml.slice(innerStart, innerEnd));
  return '';
}

function parseSheetChunk(xml: string, shared: string[], cursor: ParseCursor, maxRows: number): boolean {
  const len = xml.length;
  let pos = cursor.pos;
  let processed = 0;

  while (processed < maxRows) {
    const rs = xml.indexOf('<row', pos);
    if (rs === -1) {
      cursor.pos = len;
      return true;
    }
    if (!isTagChar(xml.charCodeAt(rs + 4))) {
      pos = rs + 4;
      continue;
    }
    const rowTagEnd = xml.indexOf('>', rs + 4);
    if (rowTagEnd === -1) {
      cursor.pos = len;
      return true;
    }
    if (xml.charCodeAt(rowTagEnd - 1) === 47) {
      pos = rowTagEnd + 1;
      processed++;
      continue;
    }
    const rowClose = xml.indexOf('</row>', rowTagEnd + 1);
    if (rowClose === -1) {
      cursor.pos = len;
      return true;
    }

    let rowNumber = rowNumberFromTag(xml.slice(rs, rowTagEnd + 1));
    if (!rowNumber) rowNumber = cursor.rows.length + 1;
    const cells: Record<number, string> = {};
    let hasContent = false;
    let cp = rowTagEnd + 1;

    while (cp < rowClose) {
      const cs = xml.indexOf('<c', cp);
      if (cs === -1 || cs >= rowClose) break;
      if (!isTagChar(xml.charCodeAt(cs + 2))) {
        cp = cs + 2;
        continue;
      }
      const cTagEnd = xml.indexOf('>', cs + 2);
      if (cTagEnd === -1 || cTagEnd > rowClose) break;

      const selfClose = xml.charCodeAt(cTagEnd - 1) === 47;
      let innerStart = cTagEnd + 1;
      let innerEnd = cTagEnd + 1;
      let next: number;
      if (selfClose) {
        next = cTagEnd + 1;
      } else {
        const ce = xml.indexOf('</c>', cTagEnd + 1);
        if (ce === -1 || ce > rowClose) break;
        innerEnd = ce;
        next = ce + 4;
      }

      if (!selfClose) {
        const attrs = xml.slice(cs, cTagEnd + 1);
        const ref = attrOfTag(attrs, 'r');
        if (ref) {
          const text = cellValue(xml, attrs, innerStart, innerEnd, shared);
          if (text !== '') {
            cells[colFromRef(ref)] = text;
            hasContent = true;
          }
        }
      }
      cp = next;
    }

    if (hasContent) cursor.rows.push({ rowNumber, cells });
    pos = rowClose + 6;
    processed++;
  }

  cursor.pos = pos;
  return false;
}

function yieldToUi(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

export async function parseSheetXmlAsync(
  xml: string,
  shared: string[],
  onProgress?: (ratio: number) => void,
  rowsPerChunk = 700,
): Promise<SheetRow[]> {
  const cursor: ParseCursor = { pos: 0, rows: [] };
  const len = xml.length;
  await yieldToUi();
  for (;;) {
    const done = parseSheetChunk(xml, shared, cursor, rowsPerChunk);
    onProgress?.(len > 0 ? Math.min(1, cursor.pos / len) : 1);
    if (done) break;
    await yieldToUi();
  }
  return cursor.rows;
}

export function parseSheetXml(xml: string, shared: string[]): SheetRow[] {
  const cursor: ParseCursor = { pos: 0, rows: [] };
  while (!parseSheetChunk(xml, shared, cursor, 100000)) {
    // continua até o fim
  }
  return cursor.rows;
}

const META_FILES = new Set(['xl/workbook.xml', 'xl/_rels/workbook.xml.rels', 'xl/sharedStrings.xml', 'xl/strings.xml']);

export function openWorkbook(data: Uint8Array): WorkbookReader {
  const meta = unzipSync(data, { filter: (f) => META_FILES.has(f.name) });
  const workbookXml = readText(meta, 'xl/workbook.xml');
  if (!workbookXml) throw new Error('Arquivo Excel inválido: xl/workbook.xml ausente');
  const relsXml = readText(meta, 'xl/_rels/workbook.xml.rels') ?? '';
  const rels = parseRelationships(relsXml);
  const relById = new Map(rels.map((r) => [r.id, r]));
  const entries = parseSheetEntries(workbookXml);
  const sheetNames: string[] = [];
  const paths = new Map<string, string>();
  for (const entry of entries) {
    const rel = relById.get(entry.relId);
    if (!rel) continue;
    if (!sheetNames.includes(entry.name)) {
      sheetNames.push(entry.name);
      paths.set(entry.name, resolveTarget('xl', rel.target));
    }
  }

  let shared: string[] | null = null;
  const cache = new Map<string, SheetRow[]>();

  async function loadSheet(name: string, onProgress?: (ratio: number) => void): Promise<SheetRow[]> {
    const cached = cache.get(name);
    if (cached) {
      onProgress?.(1);
      return cached;
    }
    const path = paths.get(name);
    if (!path) throw new Error(`Aba "${name}" não encontrada no arquivo`);
    if (!shared) {
      const sf = unzipSync(data, { filter: (f) => f.name === 'xl/sharedStrings.xml' });
      const sx = sf['xl/sharedStrings.xml'];
      if (sx) shared = extractSharedStrings(textDecoder.decode(sx));
      else shared = [];
    }
    const sheetFiles = unzipSync(data, { filter: (f) => f.name === path });
    const bytes = sheetFiles[path];
    if (!bytes) throw new Error(`Aba "${name}" não encontrada no arquivo`);
    onProgress?.(0.02);
    await yieldToUi();
    const xml = textDecoder.decode(bytes);
    const rows = await parseSheetXmlAsync(xml, shared, (ratio) => onProgress?.(0.06 + ratio * 0.94));
    cache.set(name, rows);
    return rows;
  }

  return { sheetNames, loadSheet };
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
    if (!result.sheets[entry.name]) result.sheetNames.push(entry.name);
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


