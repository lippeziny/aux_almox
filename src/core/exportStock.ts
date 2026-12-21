import { unzipSync, zipSync, strFromU8, strToU8 } from 'fflate';
import { parseRelationships, parseSheetEntries, resolveTarget, setCellNumber, setCellString, attrOf } from './xlsx/xml';
import { roundTo } from './format';
import type { ImportMapping } from './types';

export interface ExportStockRow {
  code: string;
  description: string;
  quantity: number;
  unit: string;
  warehouseName: string;
  managed: boolean;
  sourceSheet: string;
  sourceRow: number | null;
}

function colLetter(index: number): string {
  let n = index + 1;
  let out = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

function findSheetPath(files: Record<string, Uint8Array>, wanted: string): string | null {
  const dec = new TextDecoder('utf-8');
  const wb = files['xl/workbook.xml'] ? dec.decode(files['xl/workbook.xml']) : '';
  const entries = parseSheetEntries(wb);
  const entry = entries.find((e) => e.name === wanted) ?? entries[0];
  if (!entry) return null;
  const rels = files['xl/_rels/workbook.xml.rels'] ? dec.decode(files['xl/_rels/workbook.xml.rels']) : '';
  const rel = parseRelationships(rels).find((r) => r.id === entry.relId);
  if (!rel) return null;
  return resolveTarget('xl', rel.target);
}

function getMaxRow(xml: string): number {
  let max = 0;
  const re = /<row\b[^>]*?\br="(\d+)"/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml))) max = Math.max(max, Number(m[1]));
  return max;
}

function getRowXml(xml: string, row: number): string | null {
  const re = new RegExp(`<row\\b[^>]*?\\br="${row}"[^>]*(?:\\/>|>[\\s\\S]*?<\\/row>)`);
  const m = re.exec(xml);
  return m ? m[0] : null;
}

function stylesOfRow(rowXml: string): Map<string, string> {
  const map = new Map<string, string>();
  const re = /<c\b([^>]*?)(?:\/>|>[\s\S]*?<\/c>)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(rowXml))) {
    const ref = attrOf(m[1], 'r');
    const style = attrOf(m[1], 's');
    const cm = ref ? /^[A-Z]+/.exec(ref) : null;
    if (cm) map.set(cm[0], style ?? '');
  }
  return map;
}

function buildBlankRow(rowNum: number, styles: Map<string, string>): string {
  const cells: string[] = [];
  const cols = Array.from(styles.keys()).sort((a, b) => {
    const val = (s: string) => s.split('').reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0);
    return val(a) - val(b);
  });
  for (const col of cols) {
    const s = styles.get(col);
    cells.push(`<c r="${col}${rowNum}"${s ? ` s="${s}"` : ''}/>`);
  }
  return `<row r="${rowNum}">${cells.join('')}</row>`;
}

function insertRowsAtEnd(sheetXml: string, newRows: string[]): string {
  if (newRows.length === 0) return sheetXml;
  const close = sheetXml.indexOf('</sheetData>');
  if (close === -1) throw new Error('Planilha de estoque sem dados.');
  return sheetXml.slice(0, close) + newRows.join('') + sheetXml.slice(close);
}

function updateDimension(sheetXml: string, maxRow: number): string {
  return sheetXml.replace(
    /<dimension\b([^>]*?)\bref="([A-Z]+)(\d+):([A-Z]+)(\d+)"/,
    (m, pre: string, c1: string, r1: string, c2: string) =>
      `<dimension${pre}ref="${c1}${r1}:${c2}${maxRow}"`,
  );
}

export function buildUpdatedStockWorkbook(
  original: Uint8Array,
  mapping: ImportMapping,
  rows: ExportStockRow[],
): Uint8Array {
  const files = unzipSync(original) as Record<string, Uint8Array>;
  const dec = new TextDecoder('utf-8');
  const enc = new TextEncoder();
  const sheetPath = findSheetPath(files, mapping.sheetName);
  if (!sheetPath || !files[sheetPath]) throw new Error('Aba de estoque do arquivo original não encontrada.');
  let xml = dec.decode(files[sheetPath]);

  const qtyCol = mapping.quantity;
  const whCol = mapping.warehouse;
  const codeCol = mapping.code;
  const descCol = mapping.description;
  const unitCol = mapping.unit ?? null;
  if (qtyCol === null || qtyCol === undefined || qtyCol < 0) throw new Error('Mapeamento de quantidade não encontrado.');

  const sourceRows = rows.filter((r) => r.sourceRow && r.sourceRow > 0);
  const lastDataRow = sourceRows.reduce((m, r) => Math.max(m, r.sourceRow ?? 0), 0) || getMaxRow(xml);
  const maxExistingRow = Math.max(getMaxRow(xml), lastDataRow);

  for (const r of rows) {
    if (!r.managed || !r.sourceRow) continue;
    const ref = `${colLetter(qtyCol)}${r.sourceRow}`;
    xml = setCellNumber(xml, ref, roundTo(r.quantity, 6));
  }

  const newRows = rows.filter((r) => r.managed && !(r.sourceRow && r.sourceRow > 0));
  if (newRows.length > 0) {
    const lastRowXml = getRowXml(xml, lastDataRow);
    if (!lastRowXml) throw new Error('Não foi possível copiar a formatação da planilha de estoque.');
    const styles = stylesOfRow(lastRowXml);
    const built: string[] = [];
    let rowNum = maxExistingRow;
    for (const r of newRows) {
      rowNum++;
      let rowXml = buildBlankRow(rowNum, styles);
      const setStr = (col: number | null | undefined, value: string) => {
        if (col === null || col === undefined || col < 0) return;
        rowXml = setCellString(rowXml, `${colLetter(col)}${rowNum}`, value);
      };
      setStr(codeCol, r.code);
      setStr(descCol, r.description);
      rowXml = setCellNumber(rowXml, `${colLetter(qtyCol)}${rowNum}`, roundTo(r.quantity, 6));
      setStr(unitCol, r.unit);
      setStr(whCol, r.warehouseName);
      built.push(rowXml);
    }
    xml = insertRowsAtEnd(xml, built);
    xml = updateDimension(xml, rowNum);
  }

  files[sheetPath] = strToU8(xml);
  return zipSync(files, { level: 6 });
}

export function exportStockFileName(now: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `estoque_atualizado_${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}_${p(now.getHours())}${p(now.getMinutes())}.xlsx`;
}

export { strFromU8 };
