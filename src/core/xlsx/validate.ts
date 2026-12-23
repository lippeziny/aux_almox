import { unzipSync } from 'fflate';
import { parseRelationships, parseSheetEntries, resolveTarget } from './xml';

function checkXmlWellFormed(xml: string, label: string): void {
  const stack: string[] = [];
  const re = /<\?[\s\S]*?\?>|<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<\/([A-Za-z_][\w:.-]*)\s*>|<([A-Za-z_][\w:.-]*)(?:\s[^<>]*?)?(\/?)>/g;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml))) {
    if (xml.slice(last, m.index).includes('<')) throw new Error('XML malformado em ' + label);
    last = re.lastIndex;
    if (m[1]) {
      const open = stack.pop();
      if (open !== m[1]) throw new Error('XML malformado em ' + label + ': fecha ' + m[1]);
    } else if (m[2] && m[3] !== '/') {
      stack.push(m[2]);
    }
  }
  if (stack.length > 0 || xml.slice(last).includes('<')) throw new Error('XML malformado em ' + label);
}

function colIndex(col: string): number {
  let n = 0;
  for (const ch of col) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n;
}

function validateSheetXml(xml: string, label: string): void {
  const merges: string[] = [];
  const mergeBlock = /<mergeCells\b[^>]*>([\s\S]*?)<\/mergeCells>/.exec(xml);
  if (mergeBlock) {
    for (const m of mergeBlock[1].matchAll(/<mergeCell\b[^>]*\bref="([^"]+)"/g)) merges.push(m[1]);
  }
  const unique = new Set(merges);
  if (unique.size !== merges.length) throw new Error('Excel inválido: merge duplicado em ' + label);
  const rects = merges.map((ref) => {
    const mm = /^([A-Z]+)(\d+):([A-Z]+)(\d+)$/.exec(ref);
    if (!mm) throw new Error('Excel inválido: merge inválido ' + ref);
    return { ref, c1: colIndex(mm[1]), r1: Number(mm[2]), c2: colIndex(mm[3]), r2: Number(mm[4]) };
  });
  for (let i = 0; i < rects.length; i++) {
    for (let j = i + 1; j < rects.length; j++) {
      const a = rects[i];
      const b = rects[j];
      if (a.c1 <= b.c2 && b.c1 <= a.c2 && a.r1 <= b.r2 && b.r1 <= a.r2) {
        throw new Error('Excel inválido: merges sobrepostos ' + a.ref + ' e ' + b.ref);
      }
    }
  }
  let prevRow = 0;
  for (const rm of xml.matchAll(/<row\b[^>]*\br="(\d+)"[^>]*>([\s\S]*?)<\/row>/g)) {
    const row = Number(rm[1]);
    if (row <= prevRow) throw new Error('Excel inválido: linhas fora de ordem em ' + label);
    prevRow = row;
    let prevCol = 0;
    for (const cm of rm[2].matchAll(/<c\b[^>]*\br="([A-Z]+)(\d+)"/g)) {
      const rr = Number(cm[2]);
      const cc = colIndex(cm[1]);
      if (rr !== row || cc <= prevCol) throw new Error('Excel inválido: célula fora de ordem em ' + label + ' ' + cm[1] + cm[2]);
      prevCol = cc;
    }
  }
}

function validateDrawing(
  xml: string,
  label: string,
  files: Record<string, Uint8Array>,
  dec: TextDecoder,
): void {
  const ids = new Set<string>();
  const names = new Set<string>();
  for (const m of xml.matchAll(/<xdr:cNvPr\b[^>]*>/g)) {
    const id = /\bid="([^"]+)"/.exec(m[0])?.[1] ?? '';
    const name = /\bname="([^"]*)"/.exec(m[0])?.[1] ?? '';
    if (id) {
      if (ids.has(id)) throw new Error('Excel inválido: id de desenho duplicado em ' + label + ': ' + id);
      ids.add(id);
    }
    if (name) {
      if (names.has(name)) throw new Error('Excel inválido: nome de desenho duplicado em ' + label + ': ' + name);
      names.add(name);
    }
  }
  const relPath = label.replace(/([^/]+)$/, '_rels/$1.rels');
  const rels = files[relPath] ? parseRelationships(dec.decode(files[relPath])) : [];
  const relMap = new Map(rels.map((r) => [r.id, r]));
  for (const m of xml.matchAll(/<a:blip\b[^>]*\br:embed="([^"]+)"/g)) {
    const rel = relMap.get(m[1]);
    if (!rel) throw new Error('Excel inválido: imagem sem relação em ' + label);
    const target = resolveTarget(label.replace(/\/[^/]+$/, ''), rel.target);
    if (!files[target]) throw new Error('Excel inválido: imagem inexistente ' + rel.target);
  }
}

export function validateXlsx(bytes: Uint8Array): void {
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(bytes) as Record<string, Uint8Array>;
  } catch {
    throw new Error('Arquivo Excel inválido: não foi possível ler o pacote ZIP.');
  }
  const dec = new TextDecoder('utf-8');
  const text = (p: string): string => {
    if (!files[p]) throw new Error('Arquivo Excel inválido: parte ausente ' + p);
    return dec.decode(files[p]);
  };
  for (const req of ['[Content_Types].xml', '_rels/.rels', 'xl/workbook.xml', 'xl/_rels/workbook.xml.rels']) {
    const xml = text(req);
    checkXmlWellFormed(xml, req);
  }
  if (files['xl/calcChain.xml']) throw new Error('Arquivo Excel inválido: calcChain residual.');
  const workbook = text('xl/workbook.xml');
  const wbRels = parseRelationships(text('xl/_rels/workbook.xml.rels'));
  const relIds = new Set<string>();
  for (const r of wbRels) {
    if (relIds.has(r.id)) throw new Error('Arquivo Excel inválido: relação duplicada ' + r.id);
    relIds.add(r.id);
    if (!files[resolveTarget('xl', r.target)]) {
      throw new Error('Arquivo Excel inválido: relação aponta para parte inexistente ' + r.target);
    }
  }
  const sheets = parseSheetEntries(workbook);
  const names = new Set<string>();
  const sheetIds = new Set<string>();
  const sheetPaths: string[] = [];
  for (const sh of sheets) {
    if (names.has(sh.name.toLowerCase())) throw new Error('Arquivo Excel inválido: aba duplicada ' + sh.name);
    names.add(sh.name.toLowerCase());
    if (sheetIds.has(String(sh.sheetId))) throw new Error('Arquivo Excel inválido: sheetId duplicado');
    sheetIds.add(String(sh.sheetId));
    const rel = wbRels.find((r) => r.id === sh.relId);
    if (!rel) throw new Error('Arquivo Excel inválido: aba sem relação ' + sh.name);
    const path = resolveTarget('xl', rel.target);
    const xml = text(path);
    checkXmlWellFormed(xml, path);
    validateSheetXml(xml, path);
    sheetPaths.push(path);
  }
  const ct = text('[Content_Types].xml');
  checkXmlWellFormed(ct, '[Content_Types].xml');
  const hasPngDefault = /<Default[^>]*Extension="png"[^>]*ContentType="image\/png"/i.test(ct);
  const media = Object.keys(files).filter((k) => /^xl\/media\/.*\.png$/i.test(k));
  if (media.length > 0 && !hasPngDefault) throw new Error('Arquivo Excel inválido: tipo PNG ausente em [Content_Types].xml.');
  for (const k of Object.keys(files)) {
    if (/^xl\/drawings\/drawing\d+\.xml$/.test(k)) {
      if (!ct.includes('PartName="/' + k + '"')) throw new Error('Arquivo Excel inválido: drawing sem content type ' + k);
      const dxml = text(k);
      checkXmlWellFormed(dxml, k);
      validateDrawing(dxml, k, files, dec);
    } else if (/\.xml$|\.rels$/.test(k)) {
      checkXmlWellFormed(dec.decode(files[k]), k);
    }
  }
  for (const sp of sheetPaths) {
    const relPath = sp.replace(/([^/]+)$/, '_rels/$1.rels');
    if (!files[relPath]) continue;
    for (const r of parseRelationships(dec.decode(files[relPath]))) {
      const target = resolveTarget(sp.replace(/\/[^/]+$/, ''), r.target);
      if (!files[target]) throw new Error('Arquivo Excel inválido: relação de aba sem destino ' + r.target);
    }
  }
}

export function checkXml(xml: string, label: string): void {
  checkXmlWellFormed(xml, label);
}
