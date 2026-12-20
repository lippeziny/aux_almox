const NAMED: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
};

export function decodeXml(s: string): string {
  if (!s || s.indexOf('&') === -1) return s ?? '';
  return s
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, h: string) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_m, d: string) => String.fromCodePoint(parseInt(d, 10)))
    .replace(/&(amp|lt|gt|quot|apos);/g, (_m, n: string) => NAMED[n]);
}

export function escapeXml(s: string): string {
  return (s ?? '')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export function colToIndex(col: string): number {
  let n = 0;
  for (let i = 0; i < col.length; i++) {
    n = n * 26 + (col.charCodeAt(i) - 64);
  }
  return n - 1;
}

export function indexToCol(index: number): string {
  let n = index + 1;
  let out = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

export function splitRef(ref: string): { col: number; row: number } {
  const m = /^([A-Z]+)(\d+)$/.exec(ref);
  if (!m) throw new Error(`Referência inválida: ${ref}`);
  return { col: colToIndex(m[1]), row: Number(m[2]) };
}

export function makeRef(col: number, row: number): string {
  return `${indexToCol(col)}${row}`;
}

const attrRegexCache = new Map<string, RegExp>();

export function attrOf(attrs: string, name: string): string | null {
  let re = attrRegexCache.get(name);
  if (!re) {
    re = new RegExp(`(?:^|\\s)${name}="([^"]*)"`);
    attrRegexCache.set(name, re);
  }
  const m = re.exec(attrs);
  return m ? m[1] : null;
}

export function styleAttrOf(attrs: string): string {
  const s = attrOf(attrs, 's');
  return s !== null ? ` s="${s}"` : '';
}

export interface CellLocation {
  start: number;
  end: number;
  attrs: string;
  inner: string;
  full: string;
}

export function findCell(xml: string, ref: string): CellLocation | null {
  const re = new RegExp(`<c\\b([^>]*?\\br="${ref}"[^>]*?)(?:/>|>([\\s\\S]*?)</c>)`);
  const m = re.exec(xml);
  if (!m) return null;
  return {
    start: m.index,
    end: m.index + m[0].length,
    attrs: m[1],
    inner: m[2] ?? '',
    full: m[0],
  };
}

export function readCellStyle(xml: string, ref: string): string {
  const c = findCell(xml, ref);
  if (!c) return '';
  const s = attrOf(c.attrs, 's');
  return s !== null ? s : '';
}

function locateRow(xml: string, row: number): { start: number; end: number; attrs: string; inner: string; selfClosing: boolean } | null {
  const re = new RegExp(`<row\\b([^>]*?\\br="${row}"[^>]*?)(?:/>|>([\\s\\S]*?)</row>)`);
  const m = re.exec(xml);
  if (!m) return null;
  return {
    start: m.index,
    end: m.index + m[0].length,
    attrs: m[1],
    inner: m[2] ?? '',
    selfClosing: m[2] === undefined && m[0].endsWith('/>'),
  };
}

function buildCellXml(ref: string, style: string, inner: string, isString: boolean): string {
  const s = style !== '' ? ` s="${style}"` : '';
  if (isString) return `<c r="${ref}"${s} t="inlineStr"><is><t xml:space="preserve">${escapeXml(inner)}</t></is></c>`;
  return `<c r="${ref}"${s}>${inner}</c>`;
}

function upsertCell(xml: string, ref: string, build: (style: string) => string, defaultStyle = ''): string {
  const row = splitRef(ref).row;
  const r = locateRow(xml, row);
  if (!r) {
    const newRow = `<row r="${row}">${build(defaultStyle)}</row>`;
    const re = /<row\b[^>]*\br="(\d+)"[^>]*?(?:\/>|>)/g;
    let insertAt = -1;
    let m: RegExpExecArray | null;
    while ((m = re.exec(xml))) {
      if (Number(m[1]) > row) {
        insertAt = m.index;
        break;
      }
    }
    if (insertAt === -1) {
      const close = xml.indexOf('</sheetData>');
      if (close === -1) throw new Error('sheetData não encontrado');
      insertAt = close;
    }
    return xml.slice(0, insertAt) + newRow + xml.slice(insertAt);
  }

  let inner = r.inner;
  const cellRe = new RegExp(`<c\\b([^>]*?\\br="${ref}"[^>]*?)(?:/>|>([\\s\\S]*?)</c>)`);
  const existing = cellRe.exec(inner);
  if (existing) {
    const style = attrOf(existing[1], 's') ?? '';
    inner = inner.slice(0, existing.index) + build(style) + inner.slice(existing.index + existing[0].length);
  } else {
    const newCol = splitRef(ref).col;
    const all = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g;
    let insertAt = inner.length;
    let cm: RegExpExecArray | null;
    while ((cm = all.exec(inner))) {
      const cref = attrOf(cm[1], 'r');
      if (cref && splitRef(cref).col > newCol) {
        insertAt = cm.index;
        break;
      }
    }
    const cellXml = build(defaultStyle);
    inner = inner.slice(0, insertAt) + cellXml + inner.slice(insertAt);
  }

  const openTag = r.selfClosing ? `<row${r.attrs}>` : `<row${r.attrs}>`;
  const rebuilt = `${openTag}${inner}</row>`;
  return xml.slice(0, r.start) + rebuilt + xml.slice(r.end);
}

export function setCellString(xml: string, ref: string, value: string, defaultStyle = ''): string {
  const text = value ?? '';
  return upsertCell(
    xml,
    ref,
    (style) => {
      const s = style !== '' ? ` s="${style}"` : '';
      if (text === '') return `<c r="${ref}"${s} t="n"></c>`;
      return `<c r="${ref}"${s} t="inlineStr"><is><t xml:space="preserve">${escapeXml(text)}</t></is></c>`;
    },
    defaultStyle,
  );
}

export function numToXml(n: number): string {
  if (!Number.isFinite(n)) return '0';
  const rounded = Math.round(n * 1e6) / 1e6;
  const s = String(rounded);
  if (s.includes('e') || s.includes('E')) return rounded.toFixed(6).replace(/0+$/, '').replace(/\.$/, '');
  return s;
}

export function setCellNumber(xml: string, ref: string, value: number | null, defaultStyle = ''): string {
  return upsertCell(
    xml,
    ref,
    (style) => {
      const s = style !== '' ? ` s="${style}"` : '';
      if (value === null || !Number.isFinite(value)) return `<c r="${ref}"${s} t="n"></c>`;
      return `<c r="${ref}"${s}><v>${numToXml(value)}</v></c>`;
    },
    defaultStyle,
  );
}

export function setCellFormulaValue(xml: string, ref: string, value: number): string {
  const cell = findCell(xml, ref);
  if (!cell) return xml;
  const v = numToXml(value);
  let inner = cell.inner;
  if (/<v>[\s\S]*?<\/v>/.test(inner)) {
    inner = inner.replace(/<v>[\s\S]*?<\/v>/, `<v>${v}</v>`);
  } else if (/<f[\s\S]*?(?:\/>|<\/f>)/.test(inner)) {
    inner = inner.replace(/(<f[\s\S]*?(?:\/>|<\/f>))/, `$1<v>${v}</v>`);
  } else {
    inner = `${inner}<v>${v}</v>`;
  }
  return xml.slice(0, cell.start) + buildCellXml(ref, attrOf(cell.attrs, 's') ?? '', inner, false) + xml.slice(cell.end);
}

export function removeDrawingElements(xml: string): string {
  return xml.replace(/<drawing\b[^>]*\/>/g, '');
}

export function addDrawingRef(xml: string, relId: string): string {
  let out = xml;
  if (!/xmlns:r=/.test(out.slice(0, out.indexOf('>') + 1))) {
    out = out.replace(/<worksheet\b/, '<worksheet xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"');
  }
  const tag = `<drawing r:id="${relId}"/>`;
  const anchors = ['<legacyDrawing', '<legacyDrawingHF', '<picture', '<oleObjects', '<controls', '<webPublishItems', '<tableParts', '<extLst'];
  let idx = -1;
  for (const a of anchors) {
    const i = out.indexOf(a);
    if (i !== -1 && (idx === -1 || i < idx)) idx = i;
  }
  if (idx === -1) idx = out.lastIndexOf('</worksheet>');
  return out.slice(0, idx) + tag + out.slice(idx);
}

export function parseRelationships(xml: string): { id: string; type: string; target: string }[] {
  const out: { id: string; type: string; target: string }[] = [];
  const re = /<Relationship\b([^>]*?)\/>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml))) {
    const attrs = m[1];
    const id = attrOf(attrs, 'Id');
    const type = attrOf(attrs, 'Type');
    const target = attrOf(attrs, 'Target') ?? '';
    if (id && type) out.push({ id, type, target: decodeXml(target) });
  }
  return out;
}

export function resolveTarget(baseDir: string, target: string): string {
  if (target.startsWith('/')) return target.slice(1);
  const stack = baseDir.split('/').filter(Boolean);
  for (const part of target.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') stack.pop();
    else stack.push(part);
  }
  return stack.join('/');
}

export function parseSheetEntries(workbookXml: string): { name: string; sheetId: string; relId: string }[] {
  const out: { name: string; sheetId: string; relId: string }[] = [];
  const re = /<sheet\b([^>]*?)\/>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(workbookXml))) {
    const attrs = m[1];
    const name = attrOf(attrs, 'name') ?? '';
    const sheetId = attrOf(attrs, 'sheetId') ?? '';
    const relId = attrOf(attrs, 'r:id') ?? '';
    out.push({ name: decodeXml(name), sheetId, relId });
  }
  return out;
}

export function extractTextRuns(inner: string): string {
  const parts: string[] = [];
  const re = /<t\b[^>]*>([\s\S]*?)<\/t>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(inner))) parts.push(decodeXml(m[1]));
  return parts.join('');
}

export function extractSharedStrings(xml: string): string[] {
  const out: string[] = [];
  const re = /<si\b[^>]*>([\s\S]*?)<\/si>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml))) out.push(extractTextRuns(m[1]));
  return out;
}
