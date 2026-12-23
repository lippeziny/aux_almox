import { unzipSync, zipSync, strFromU8, strToU8 } from 'fflate';
import {
  addDrawingRef,
  attrOf,
  decodeXml,
  escapeXml,
  parseRelationships,
  parseSheetEntries,
  resolveTarget,
  removeDrawingElements,
} from './xml';
import { validateXlsx } from './validate';

export { validateXlsx };

export interface Anchor {
  fromCol: number;
  fromRow: number;
  toCol: number;
  toRow: number;
  fromColOff?: number;
  fromRowOff?: number;
  toColOff?: number;
  toRowOff?: number;
}

export interface SignaturePlacement {
  anchor: Anchor;
  png: Uint8Array;
  name: string;
}

const DRAWING_NS =
  'xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" ' +
  'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" ' +
  'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
const REL_NS = 'http://schemas.openxmlformats.org/package/2006/relationships';
const REL_TYPE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';

function anchorXml(p: SignaturePlacement, relId: string, id: number): string {
  const a = p.anchor;
  const name = escapeXml(p.name || `Assinatura ${id}`);
  const fco = a.fromColOff ?? 0;
  const fro = a.fromRowOff ?? 0;
  const tco = a.toColOff ?? 0;
  const tro = a.toRowOff ?? 0;
  return (
    `<xdr:twoCellAnchor editAs="oneCell">` +
    `<xdr:from><xdr:col>${a.fromCol}</xdr:col><xdr:colOff>${fco}</xdr:colOff><xdr:row>${a.fromRow}</xdr:row><xdr:rowOff>${fro}</xdr:rowOff></xdr:from>` +
    `<xdr:to><xdr:col>${a.toCol}</xdr:col><xdr:colOff>${tco}</xdr:colOff><xdr:row>${a.toRow}</xdr:row><xdr:rowOff>${tro}</xdr:rowOff></xdr:to>` +
    `<xdr:pic>` +
    `<xdr:nvPicPr><xdr:cNvPr id="${id}" name="${name}"/><xdr:cNvPicPr><a:picLocks noChangeAspect="1"/></xdr:cNvPicPr></xdr:nvPicPr>` +
    `<xdr:blipFill><a:blip r:embed="${relId}"/><a:stretch><a:fillRect/></a:stretch></xdr:blipFill>` +
    `<xdr:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></xdr:spPr>` +
    `</xdr:pic><xdr:clientData/></xdr:twoCellAnchor>`
  );
}

export function buildDrawingXml(placements: SignaturePlacement[]): string {
  const anchors = placements.map((p, i) => anchorXml(p, `rId${i + 1}`, i + 2)).join('');
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<xdr:wsDr ${DRAWING_NS}>${anchors}</xdr:wsDr>`;
}

export function buildDrawingRels(imagePaths: string[]): string {
  const rels = imagePaths
    .map(
      (p, i) =>
        `<Relationship Id="rId${i + 1}" Type="${REL_TYPE}/image" Target="${escapeXml(p)}"/>`,
    )
    .join('');
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="${REL_NS}">${rels}</Relationships>`;
}

function nextRelId(relsXml: string): number {
  const rels = parseRelationships(relsXml);
  let max = 0;
  for (const r of rels) {
    const m = /^rId(\d+)$/.exec(r.id);
    if (m) max = Math.max(max, Number(m[1]));
  }
  return max + 1;
}

function sheetRelsPath(sheetPath: string): string {
  const parts = sheetPath.split('/');
  const file = parts.pop()!;
  return `${parts.join('/')}/_rels/${file}.rels`;
}

function sanitizeSheetName(name: string, taken: Set<string>): string {
  let base = name.replace(/[\[\]:*?/\\]/g, ' ').trim().slice(0, 31) || 'Folha';
  let candidate = base;
  let n = 2;
  while (taken.has(candidate.toLowerCase())) {
    const suffix = ` ${n}`;
    candidate = base.slice(0, 31 - suffix.length) + suffix;
    n++;
  }
  taken.add(candidate.toLowerCase());
  return candidate;
}

export interface WorkbookSpec {
  sheetName: string;
  pageCount: number;
  printArea: string;
  buildPage: (baseXml: string, page: number, pages: number) => { xml: string; placements: SignaturePlacement[] };
  patchStyles?: (stylesXml: string) => string;
}

export function assembleWorkbook(template: Uint8Array, spec: WorkbookSpec): { bytes: Uint8Array; pages: number } {
  const files = unzipSync(template) as Record<string, Uint8Array>;
  const dec = new TextDecoder('utf-8');
  const enc = new TextEncoder();
  const getText = (p: string): string | null => (files[p] ? dec.decode(files[p]) : null);

  let workbookXml = getText('xl/workbook.xml');
  const wbRelsPath = 'xl/_rels/workbook.xml.rels';
  let wbRelsXml = getText(wbRelsPath);
  let contentTypes = getText('[Content_Types].xml');
  if (!workbookXml || !wbRelsXml || !contentTypes) {
    throw new Error('Modelo Excel inválido: partes obrigatórias ausentes');
  }

  const entries = parseSheetEntries(workbookXml);
  const wbRels = parseRelationships(wbRelsXml);
  const relById = new Map(wbRels.map((r) => [r.id, r]));
  const baseEntry = entries.find((e) => e.name === spec.sheetName) ?? entries[0];
  if (!baseEntry) throw new Error('Modelo sem abas');
  const baseRel = relById.get(baseEntry.relId);
  if (!baseRel) throw new Error('Modelo sem relação para a aba principal');
  const basePath = resolveTarget('xl', baseRel.target);
  const baseRaw = getText(basePath);
  if (!baseRaw) throw new Error('Aba principal do modelo não encontrada');
  const baseXml = removeDrawingElements(baseRaw);

  const keys = Object.keys(files);
  let nextSheetNum = 1;
  let nextDrawingNum = 1;
  let nextImageNum = 1;
  for (const k of keys) {
    let m = /^xl\/worksheets\/sheet(\d+)\.xml$/.exec(k);
    if (m) nextSheetNum = Math.max(nextSheetNum, Number(m[1]) + 1);
    m = /^xl\/drawings\/drawing(\d+)\.xml$/.exec(k);
    if (m) nextDrawingNum = Math.max(nextDrawingNum, Number(m[1]) + 1);
    m = /^xl\/media\/image(\d+)\.[a-z0-9]+$/i.exec(k);
    if (m) nextImageNum = Math.max(nextImageNum, Number(m[1]) + 1);
  }

  let maxSheetId = 0;
  for (const e of entries) maxSheetId = Math.max(maxSheetId, Number(e.sheetId) || 0);
  let nextSheetId = maxSheetId + 1;
  let nextWbRel = nextRelId(wbRelsXml);
  const takenSheetNames = new Set(entries.map((e) => e.name.toLowerCase()));
  const baseIndex = entries.findIndex((e) => e.name === baseEntry.name);

  const newSheetsXml: string[] = [];
  const newWbRels: string[] = [];
  const newDefinedNames: string[] = [];
  const newOverrides: string[] = [];

  const ansi = getText('xl/styles.xml');
  if (ansi && spec.patchStyles) files['xl/styles.xml'] = enc.encode(spec.patchStyles(ansi));

  if (!/Extension="png"/i.test(contentTypes)) {
    const lastDefault = contentTypes.lastIndexOf('<Default ');
    const endOfDefault = contentTypes.indexOf('/>', lastDefault);
    if (lastDefault !== -1 && endOfDefault !== -1) {
      contentTypes =
        contentTypes.slice(0, endOfDefault + 2) +
        '<Default Extension="png" ContentType="image/png"/>' +
        contentTypes.slice(endOfDefault + 2);
    } else {
      contentTypes = contentTypes.replace('</Types>', '<Default Extension="png" ContentType="image/png"/></Types>');
    }
  }

  for (let page = 1; page <= spec.pageCount; page++) {
    const built = spec.buildPage(baseXml, page, spec.pageCount);
    let xml = built.xml;

    let sheetPath = basePath;
    let sheetName = baseEntry.name;

    if (page > 1) {
      sheetPath = `xl/worksheets/sheet${nextSheetNum++}.xml`;
      sheetName = sanitizeSheetName(`${baseEntry.name} ${page}`, takenSheetNames);
      const relId = `rId${nextWbRel++}`;
      const sheetId = nextSheetId++;
      const sheetIndex = entries.length + page - 2;
      newSheetsXml.push(
        `<sheet name="${escapeXml(sheetName)}" sheetId="${sheetId}" r:id="${relId}" xmlns:r="${REL_TYPE}"/>`,
      );
      newWbRels.push(
        `<Relationship Id="${relId}" Type="${REL_TYPE}/worksheet" Target="/${sheetPath}"/>`,
      );
      newOverrides.push(
        `<Override PartName="/${sheetPath}" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`,
      );
      newDefinedNames.push(
        `<definedName name="_xlnm.Print_Area" localSheetId="${sheetIndex}">'${sheetName.replace(/'/g, "''")}'!${spec.printArea}</definedName>`,
      );
    }

    const relsPath = sheetRelsPath(sheetPath);
    const sheetRelsOriginal = getText(relsPath) ?? '';
    const existingDrawRel = parseRelationships(sheetRelsOriginal).find((r) => /\/drawing$/.test(r.type));
    if (existingDrawRel && page === 1) {
      xml = addDrawingRef(xml, existingDrawRel.id);
      if (built.placements.length > 0) {
        const origDrawingPath = resolveTarget('xl/worksheets', existingDrawRel.target);
        let drawingXml = getText(origDrawingPath);
        if (drawingXml) {
          const drawingRelsPath = sheetRelsPath(origDrawingPath);
          let drawingRels = getText(drawingRelsPath) ?? `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="${REL_NS}"></Relationships>`;
          let relNum = nextRelId(drawingRels);
          let maxPicId = 1;
          for (const pm of drawingXml.matchAll(/<xdr:cNvPr\b[^>]*\bid="(\d+)"/g)) {
            maxPicId = Math.max(maxPicId, Number(pm[1]));
          }
          const anchors: string[] = [];
          built.placements.forEach((p, i) => {
            const imgPath = `xl/media/image${nextImageNum++}.png`;
            files[imgPath] = p.png;
            const rid = `rId${relNum++}`;
            drawingRels = drawingRels.replace(
              '</Relationships>',
              `<Relationship Id="${rid}" Type="${REL_TYPE}/image" Target="../media/${imgPath.split('/').pop()}"/></Relationships>`,
            );
            anchors.push(anchorXml(p, rid, maxPicId + 1 + i));
          });
          drawingXml = drawingXml.replace('</xdr:wsDr>', `${anchors.join('')}</xdr:wsDr>`);
          files[origDrawingPath] = enc.encode(drawingXml);
          files[drawingRelsPath] = enc.encode(drawingRels);
        }
      }
    } else if (built.placements.length > 0) {
      const drawingNum = nextDrawingNum++;
      const drawingPath = `xl/drawings/drawing${drawingNum}.xml`;
      const drawingRelsPath = `xl/drawings/_rels/drawing${drawingNum}.xml.rels`;
      let sheetRels = sheetRelsOriginal || `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="${REL_NS}"></Relationships>`;
      const relId = `rId${nextRelId(sheetRels)}`;
      sheetRels = sheetRels.replace(
        '</Relationships>',
        `<Relationship Id="${relId}" Type="${REL_TYPE}/drawing" Target="../drawings/drawing${drawingNum}.xml"/></Relationships>`,
      );
      files[relsPath] = enc.encode(sheetRels);
      xml = addDrawingRef(xml, relId);

      const imageTargets: string[] = [];
      built.placements.forEach((p) => {
        const imgPath = `xl/media/image${nextImageNum++}.png`;
        files[imgPath] = p.png;
        imageTargets.push(`../media/${imgPath.split('/').pop()}`);
      });
      files[drawingPath] = enc.encode(buildDrawingXml(built.placements));
      files[drawingRelsPath] = enc.encode(buildDrawingRels(imageTargets));
      newOverrides.push(
        `<Override PartName="/${drawingPath}" ContentType="application/vnd.openxmlformats-officedocument.drawing+xml"/>`,
      );
    }

    files[sheetPath] = enc.encode(xml);
  }

  if (newSheetsXml.length > 0) {
    workbookXml = workbookXml.replace('</sheets>', `${newSheetsXml.join('')}</sheets>`);
    if (newDefinedNames.length > 0) {
      if (/<\/definedNames>/.test(workbookXml)) {
        workbookXml = workbookXml.replace('</definedNames>', `${newDefinedNames.join('')}</definedNames>`);
      } else {
        workbookXml = workbookXml.replace('<calcPr', `<definedNames>${newDefinedNames.join('')}</definedNames><calcPr`);
      }
    }
  }
  if (newWbRels.length > 0) wbRelsXml = wbRelsXml.replace('</Relationships>', `${newWbRels.join('')}</Relationships>`);
  if (newOverrides.length > 0) contentTypes = contentTypes.replace('</Types>', `${newOverrides.join('')}</Types>`);

  // Remove calcChain: edits invalidate cached calculation chain; Excel rebuilds it.
  delete files['xl/calcChain.xml'];
  wbRelsXml = wbRelsXml.replace(/<Relationship[^>]*Type="[^"]*\/calcChain"[^>]*\/>/g, '');
  contentTypes = contentTypes.replace(/<Override[^>]*PartName="\/xl\/calcChain\.xml"[^>]*\/>/g, '');
  if (/<calcPr\b/.test(workbookXml)) {
    workbookXml = workbookXml.replace(/<calcPr\b([^>]*?)\/?>/, (m, attrs: string) => {
      const cleaned = attrs.replace(/\s*fullCalcOnLoad="[^"]*"/g, '');
      return '<calcPr' + cleaned + ' fullCalcOnLoad="1"/>';
    });
  } else {
    workbookXml = workbookXml.replace('</workbook>', '<calcPr fullCalcOnLoad="1"/></workbook>');
  }
  files['xl/workbook.xml'] = enc.encode(workbookXml);
  files[wbRelsPath] = enc.encode(wbRelsXml);
  files['[Content_Types].xml'] = enc.encode(contentTypes);

  const bytes = zipSync(files, { level: 6 });
  validateXlsx(bytes);
  return { bytes, pages: spec.pageCount };
}

export function removeCalcChainFromFiles(files: Record<string, Uint8Array>): void {
  delete files['xl/calcChain.xml'];
  const dec = new TextDecoder('utf-8');
  const enc = new TextEncoder();
  for (const key of ['xl/_rels/workbook.xml.rels', '[Content_Types].xml']) {
    if (!files[key]) continue;
    const txt = dec.decode(files[key]);
    const next = key === '[Content_Types].xml'
      ? txt.replace(/<Override[^>]*PartName="\/xl\/calcChain\.xml"[^>]*\/>/g, '')
      : txt.replace(/<Relationship[^>]*Type="[^"]*\/calcChain"[^>]*\/>/g, '');
    if (next !== txt) files[key] = enc.encode(next);
  }
}

export function templateSheetName(template: Uint8Array): { names: string[]; first: string } {
  const files = unzipSync(template);
  const xml = strFromU8(files['xl/workbook.xml']);
  const names = parseSheetEntries(xml).map((e) => e.name);
  return { names, first: names[0] ?? '' };
}

export function attrOrEmpty(attrs: string, name: string): string {
  return decodeXml(attrOf(attrs, name) ?? '');
}

export function strToBytes(s: string): Uint8Array {
  return strToU8(s);
}


function shiftFormulaRows(formula: string, mapRow: (row: number, isRangeEnd: boolean, rangeStart?: number) => number): string {
  const re = /(\$?[A-Z]{1,3})(\$?)(\d+):(\$?[A-Z]{1,3})(\$?)(\d+)|(\$?[A-Z]{1,3})(\$?)(\d+)/g;
  return formula.replace(re, (m, c1, d1, r1, c2, d2, r2, c3, d3, r3) => {
    if (r1 !== undefined) {
      const a = Number(r1);
      const b = Number(r2);
      const nb = mapRow(b, true, a);
      return `${c1}${d1}${mapRow(a, false)}:${c2}${d2}${nb}`;
    }
    return `${c3}${d3}${mapRow(Number(r3), false)}`;
  });
}

function rewriteRowXml(
  rowXml: string,
  oldRow: number,
  newRow: number,
  formulaMode: 'same' | 'copy' | 'shift',
  lastItemRow: number,
  extra: number,
): string {
  let out = rowXml.replace(/^<row\b([^>]*?)(\/?)>/, (m, attrs: string, slash: string) => {
    const a = /\br="\d+"/.test(attrs) ? attrs.replace(/\br="\d+"/, `r="${newRow}"`) : `${attrs} r="${newRow}"`;
    return `<row${a}${slash}>`;
  });
  out = out.replace(/(<c\b[^>]*?\br=")([A-Z]+)\d+(")/g, `$1$2${newRow}$3`);
  if (formulaMode !== 'same') {
    out = out.replace(/(<f\b[^>]*>)([\s\S]*?)(<\/f>)/g, (m, a: string, f: string, b: string) => {
      const mapped = shiftFormulaRows(f, (r, isEnd, start) => {
        if (formulaMode === 'copy') return r + (newRow - oldRow);
        if (isEnd && start !== undefined && r === lastItemRow && start <= lastItemRow) return lastItemRow + extra;
        return r > lastItemRow ? r + extra : r;
      });
      return a + mapped + b;
    });
  }
  return out;
}

function shiftRef(ref: string, extra: number, lastItemRow: number): string {
  return ref.replace(/^([A-Z]+)(\d+)$/, (m, col: string, row: string) => {
    const n = Number(row);
    return `${col}${n > lastItemRow ? n + extra : n}`;
  });
}

export function shiftRefByExtra(ref: string, extra: number, lastItemRow: number): string {
  return shiftRef(ref, extra, lastItemRow);
}

export function expandItemRows(
  xml: string,
  firstItemRow: number,
  lastItemRow: number,
  itemCount: number,
): { xml: string; extra: number; newLastRow: number } {
  const capacity = lastItemRow - firstItemRow + 1;
  const extra = Math.max(0, itemCount - capacity);
  if (extra <= 0) return { xml, extra: 0, newLastRow: lastItemRow };

  const sdOpen = xml.indexOf('<sheetData');
  const sdStart = xml.indexOf('>', sdOpen) + 1;
  const sdEnd = xml.indexOf('</sheetData>', sdStart);
  if (sdOpen === -1 || sdStart <= 0 || sdEnd === -1) return { xml, extra: 0, newLastRow: lastItemRow };
  const inner = xml.slice(sdStart, sdEnd);
  const rowRe = /<row\b[^>]*?(?:\/>|>[\s\S]*?<\/row>)/g;
  const rows = inner.match(rowRe) ?? [];
  let lastRowXml = '';
  const rebuilt: string[] = [];
  for (const rowXml of rows) {
    const rm = /<row\b[^>]*?\br="(\d+)"/.exec(rowXml);
    if (!rm) {
      rebuilt.push(rowXml);
      continue;
    }
    const r = Number(rm[1]);
    if (r < lastItemRow) {
      rebuilt.push(rowXml);
    } else if (r === lastItemRow) {
      lastRowXml = rowXml;
      rebuilt.push(rowXml);
      for (let d = 1; d <= extra; d++) {
        rebuilt.push(rewriteRowXml(rowXml, lastItemRow, lastItemRow + d, 'copy', lastItemRow, extra));
      }
    } else {
      rebuilt.push(rewriteRowXml(rowXml, r, r + extra, 'shift', lastItemRow, extra));
    }
  }
  if (!lastRowXml) return { xml, extra: 0, newLastRow: lastItemRow };
  let out = xml.slice(0, sdStart) + rebuilt.join('') + xml.slice(sdEnd);

  out = out.replace(/<dimension\b([^>]*?)\bref="([A-Z]+)(\d+):([A-Z]+)(\d+)"/, (m, pre: string, c1: string, r1: string, c2: string, r2: string) => {
    const endRow = Number(r2) > lastItemRow ? Number(r2) + extra : Number(r2);
    return `<dimension${pre}ref="${c1}${r1}:${c2}${endRow}"`;
  });

  const mergeMatch = /<mergeCells\b([^>]*)>([\s\S]*?)<\/mergeCells>/.exec(out);
  if (mergeMatch) {
    const mergeRe = /<mergeCell\b([^>]*?)\/>/g;
    const parts: string[] = [];
    let mm: RegExpExecArray | null;
    while ((mm = mergeRe.exec(mergeMatch[2]))) {
      const attrs = mm[1];
      const ref = attrOf(attrs, 'ref');
      if (!ref) continue;
      const refs = ref.split(':');
      const a = /^([A-Z]+)(\d+)$/.exec(refs[0]);
      const b = /^([A-Z]+)(\d+)$/.exec(refs[1] ?? refs[0]);
      if (!a || !b) {
        parts.push(mm[0]);
        continue;
      }
      const sr = Number(a[2]);
      const er = Number(b[2]);
      if (sr > lastItemRow) {
        parts.push(`<mergeCell ref="${a[1]}${sr + extra}:${b[1]}${er + extra}"/>`);
      } else if (er >= lastItemRow) {
        if (er === lastItemRow) {
          for (let d = 1; d <= extra; d++) {
            parts.push(`<mergeCell ref="${a[1]}${sr + d}:${b[1]}${er + d}"/>`);
          }
          parts.push(mm[0]);
        } else {
          parts.push(`<mergeCell ref="${a[1]}${sr}:${b[1]}${er + extra}"/>`);
        }
      } else {
        parts.push(mm[0]);
      }
    }
    let count = Number(attrOf(mergeMatch[1], 'count') ?? Number.NaN);
    const attrs = Number.isFinite(count) ? mergeMatch[1].replace(/count="\d+"/, `count="${parts.length}"`) : ` count="${parts.length}"`;
    out = out.slice(0, mergeMatch.index) + `<mergeCells${attrs}>${parts.join('')}</mergeCells>` + out.slice(mergeMatch.index + mergeMatch[0].length);
  }
  return { xml: out, extra, newLastRow: lastItemRow + extra };
}
