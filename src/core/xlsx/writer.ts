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

export interface Anchor {
  fromCol: number;
  fromRow: number;
  toCol: number;
  toRow: number;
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

export function buildDrawingXml(placements: SignaturePlacement[]): string {
  const anchors = placements
    .map((p, i) => {
      const relId = `rId${i + 1}`;
      const a = p.anchor;
      const name = escapeXml(p.name || `Assinatura ${i + 1}`);
      return (
        `<xdr:twoCellAnchor editAs="oneCell">` +
        `<xdr:from><xdr:col>${a.fromCol}</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>${a.fromRow}</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from>` +
        `<xdr:to><xdr:col>${a.toCol}</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>${a.toRow}</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:to>` +
        `<xdr:pic>` +
        `<xdr:nvPicPr><xdr:cNvPr id="${i + 2}" name="${name}"/><xdr:cNvPicPr><a:picLocks noChangeAspect="1"/></xdr:cNvPicPr></xdr:nvPicPr>` +
        `<xdr:blipFill><a:blip r:embed="${relId}"/><a:stretch><a:fillRect/></a:stretch></xdr:blipFill>` +
        `<xdr:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></xdr:spPr>` +
        `</xdr:pic><xdr:clientData/></xdr:twoCellAnchor>`
      );
    })
    .join('');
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
    m = /^xl\/media\/image(\d+)\.png$/i.exec(k);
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

    if (built.placements.length > 0) {
      const drawingNum = nextDrawingNum++;
      const drawingPath = `xl/drawings/drawing${drawingNum}.xml`;
      const drawingRelsPath = `xl/drawings/_rels/drawing${drawingNum}.xml.rels`;
      const relsPath = sheetRelsPath(sheetPath);
      let sheetRels = getText(relsPath) ?? `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="${REL_NS}"></Relationships>`;
      const relId = `rId${nextRelId(sheetRels)}`;
      sheetRels = sheetRels.replace(
        '</Relationships>',
        `<Relationship Id="${relId}" Type="${REL_TYPE}/drawing" Target="../drawings/drawing${drawingNum}.xml"/></Relationships>`,
      );
      files[relsPath] = enc.encode(sheetRels);
      xml = addDrawingRef(xml, relId);

      const imageTargets: string[] = [];
      built.placements.forEach((p, i) => {
        const imgPath = `xl/media/image${nextImageNum++}.png`;
        files[imgPath] = p.png;
        imageTargets.push(`../media/${imgPath.split('/').pop()}`);
        void i;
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

  files['xl/workbook.xml'] = enc.encode(workbookXml);
  files[wbRelsPath] = enc.encode(wbRelsXml);
  files['[Content_Types].xml'] = enc.encode(contentTypes);

  const bytes = zipSync(files, { level: 6 });
  return { bytes, pages: spec.pageCount };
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
