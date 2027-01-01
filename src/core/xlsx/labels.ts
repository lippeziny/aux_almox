import { unzipSync, zipSync } from 'fflate';
import { formatMoneyBr, formatNumberBr, isoToBr, pad2, roundTo, toIsoDate } from '../format';
import type { SignatureBox, SignatureBoxes, SignatureSlot, SignatureTag, TemplateKind, TemplateLabels } from '../types';
import { addDrawingRef, decodeXml, escapeXml, parseRelationships, parseSheetEntries, resolveTarget } from './xml';
import { extractSharedStrings } from './xml';
import { expandItemRows, removeCalcChainFromFiles, validateXlsx, type Anchor } from './writer';
import { checkXml } from './validate';

export interface HeaderValues {
  codigo_formulario?: string;
  revisao?: string;
  data_emissao?: string;
}

export interface LabelItem {
  code: string;
  description: string;
  quantity: number;
  unit: string;
  costCenter: string;
  application: string;
  unitPrice?: number | null;
  warehouseName?: string;
}

export interface LabelBuildContext {
  date: string;
  issueDate?: Date;
  documentNumber?: string | null;
  originWarehouse?: string;
  destinationWarehouse?: string;
  requesterName?: string;
  requesterMode?: string;
  signatureBoxes?: SignatureBoxes;
  requesterText?: string;
  requesterSignature?: Uint8Array | null;
  authorizerName?: string;
  authorizerSignature?: Uint8Array | null;
  clerkName?: string;
  clerkSignature?: Uint8Array | null;
  items: LabelItem[];
  headerValues?: HeaderValues;
}

export const ITEM_TAGS = [
  'item',
  'codigo',
  'descricao',
  'qtd',
  'und',
  'centro_custo',
  'aplicacao',
  'preco_unit',
  'preco_total',
] as const;

export const HEADER_TAGS = ['codigo_formulario', 'revisao', 'data_emissao'] as const;

export const KNOWN_TAGS = [
  'data',
  'deposito_origem',
  'deposito_destino',
  'solicitante',
  'solicitante_nome',
  'autorizador',
  'autorizador_nome',
  'almoxarife',
  'almoxarife_nome',
  'entregue_por',
  'retirador',
  'retirador_nome',
  'entregue_por_nome',
  'data_retirada',
  'numero_documento',
  'total',
  ...ITEM_TAGS,
  ...HEADER_TAGS,
] as const;

const ALIASES: Record<string, string> = {
  qtd: 'qtd',
  quantidade: 'qtd',
  quant: 'qtd',
  unidade: 'und',
  unid: 'und',
  und: 'und',
  un: 'und',
  cod: 'codigo',
  codigo: 'codigo',
  codigo_item: 'codigo',
  desc: 'descricao',
  descricao: 'descricao',
  cc: 'centro_custo',
  centro_custo: 'centro_custo',
  centrocusto: 'centro_custo',
  valor_unit: 'preco_unit',
  valor_unitario: 'preco_unit',
  preco_unit: 'preco_unit',
  preco_unitario: 'preco_unit',
  valor_total_item: 'preco_total',
  preco_total: 'preco_total',
  valor_total: 'total',
  total: 'total',
  data_emissao: 'data_emissao',
  data_revisao: 'data_emissao',
  data_operacao: 'data',
  data_retirada: 'data_retirada',
  deposito_origem: 'deposito_origem',
  deposito_destino: 'deposito_destino',
  solicitante: 'solicitante',
  solicitante_nome: 'solicitante_nome',
  nome_solicitante: 'solicitante_nome',
  autorizador: 'autorizador',
  autorizador_nome: 'autorizador_nome',
  nome_autorizador: 'autorizador_nome',
  almoxarife: 'almoxarife',
  almoxarife_nome: 'almoxarife_nome',
  nome_almoxarife: 'almoxarife_nome',
  entregue_por: 'entregue_por',
  entregue_por_nome: 'entregue_por_nome',
  nome_entregue_por: 'entregue_por_nome',
  retirador: 'retirador',
  retirador_nome: 'retirador_nome',
  nome_retirador: 'retirador_nome',
  numero_documento: 'numero_documento',
  numero: 'numero_documento',
  num_documento: 'numero_documento',
  documento: 'numero_documento',
  item: 'item',
  aplicacao: 'aplicacao',
  codigo_formulario: 'codigo_formulario',
  revisao: 'revisao',
};

export function normalizeTagName(raw: string): string {
  const base = (raw ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return ALIASES[base] ?? base;
}

export function defaultHeaderValues(kind: TemplateKind, today: Date = new Date()): HeaderValues {
  const data_emissao = `${pad2(today.getDate())}/${pad2(today.getMonth() + 1)}/${today.getFullYear()}`;
  if (kind === 'manifest') {
    return { codigo_formulario: 'FOR ALM 012', revisao: '001', data_emissao };
  }
  return { codigo_formulario: 'FOR ALM 01', revisao: '000', data_emissao: '12/07/2025' };
}

function suggestTag(unknown: string): string | null {
  let best: string | null = null;
  let bestDist = Infinity;
  for (const k of KNOWN_TAGS) {
    const d = levenshtein(unknown, k);
    if (d < bestDist) {
      bestDist = d;
      best = k;
    }
  }
  return best;
}

function levenshtein(a: string, b: string): number {
  const dp = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let prev = dp[0];
    dp[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = dp[j];
      dp[j] = Math.min(dp[j] + 1, dp[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = tmp;
    }
  }
  return dp[b.length];
}

const TAG_RE = /\{([^{}]*)\}/g;

function colIndex(col: string): number {
  let n = 0;
  for (const ch of col) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n;
}

function colLetter(n: number): string {
  let s = '';
  while (n > 0) {
    const r = (n - 1) % 26;
    s = String.fromCharCode(65 + r) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

interface ParsedCell {
  ref: string;
  col: number;
  row: number;
  attrs: string;
  inner: string;
  text: string;
}

function extractCellText(attrs: string, inner: string, shared: string[]): string {
  const t = /\bt="([^"]*)"/.exec(attrs)?.[1] ?? '';
  if (t === 's') {
    const v = /<v>([\s\S]*?)<\/v>/.exec(inner)?.[1] ?? '';
    const idx = Number(decodeXml(v.trim()));
    if (Number.isInteger(idx) && idx >= 0 && idx < shared.length) return shared[idx];
    return '';
  }
  if (t === 'inlineStr') {
    const parts: string[] = [];
    for (const m of inner.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)) parts.push(decodeXml(m[1]));
    return parts.join('');
  }
  if (t === 'str') {
    return decodeXml(/<v>([\s\S]*?)<\/v>/.exec(inner)?.[1] ?? '');
  }
  const v = /<v>([\s\S]*?)<\/v>/.exec(inner)?.[1];
  return v === undefined ? '' : decodeXml(v);
}

function parseSheetCells(xml: string, shared: string[]): ParsedCell[] {
  const cells: ParsedCell[] = [];
  const re = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml))) {
    const attrs = m[1];
    const ref = /\br="([A-Z]+)(\d+)"/.exec(attrs);
    if (!ref) continue;
    const inner = m[2] ?? '';
    cells.push({
      ref: `${ref[1]}${ref[2]}`,
      col: colIndex(ref[1]),
      row: Number(ref[2]),
      attrs,
      inner,
      text: extractCellText(attrs, inner, shared),
    });
  }
  return cells;
}

function getMergeMap(xml: string): Map<string, { r1: number; r2: number; c1: number; c2: number }> {
  const map = new Map<string, { r1: number; r2: number; c1: number; c2: number }>();
  const block = /<mergeCells\b[^>]*>([\s\S]*?)<\/mergeCells>/.exec(xml)?.[1] ?? '';
  for (const m of block.matchAll(/<mergeCell\b[^>]*\bref="([A-Z]+)(\d+):([A-Z]+)(\d+)"/g)) {
    const r = { c1: colIndex(m[1]), r1: Number(m[2]), c2: colIndex(m[3]), r2: Number(m[4]) };
    for (let rr = r.r1; rr <= r.r2; rr++) {
      for (let cc = r.c1; cc <= r.c2; cc++) {
        map.set(`${colLetter(cc)}${rr}`, r);
      }
    }
  }
  return map;
}

function extractTagsFromText(text: string): { raw: string; canonical: string }[] {
  const out: { raw: string; canonical: string }[] = [];
  let m: RegExpExecArray | null;
  TAG_RE.lastIndex = 0;
  while ((m = TAG_RE.exec(text))) out.push({ raw: m[1], canonical: normalizeTagName(m[1]) });
  return out;
}

interface SheetEntry {
  name: string;
  path: string;
}

function workbookSheets(files: Record<string, Uint8Array>): SheetEntry[] {
  const dec = new TextDecoder('utf-8');
  const wb = dec.decode(files['xl/workbook.xml']);
  const rels = parseRelationships(dec.decode(files['xl/_rels/workbook.xml.rels']));
  const relMap = new Map(rels.map((r) => [r.id, r]));
  return parseSheetEntries(wb).map((s) => ({
    name: s.name,
    path: resolveTarget('xl', relMap.get(s.relId)?.target ?? ''),
  }));
}

export function analyzeTemplate(bytes: Uint8Array): TemplateLabels {
  const files = unzipSync(bytes) as Record<string, Uint8Array>;
  const dec = new TextDecoder('utf-8');
  const shared = extractSharedStrings(files['xl/sharedStrings.xml'] ? dec.decode(files['xl/sharedStrings.xml']) : '');
  const recognized = new Set<string>();
  const unknownMap = new Map<string, string | null>();
  const itemTags = new Set<string>();
  const headerTags = new Set<string>();
  const signatureWarnings = new Set<string>();
  const signatureSlots: SignatureSlot[] = [];
  const seenSlots = new Set<string>();
  for (const sheet of workbookSheets(files)) {
    const xml = dec.decode(files[sheet.path]);
    const merges = getMergeMap(xml);
    const metrics = sheetMetrics(xml);
    for (const cell of parseSheetCells(xml, shared)) {
      if (!cell.text.includes('{')) continue;
      const tags = extractTagsFromText(cell.text);
      const stripped = cell.text.replace(TAG_RE, '').replace(/[_\\)\s\n\r]+/g, '');
      for (const tag of tags) {
        if ((KNOWN_TAGS as readonly string[]).includes(tag.canonical)) {
          recognized.add(tag.canonical);
          if ((ITEM_TAGS as readonly string[]).includes(tag.canonical)) itemTags.add(tag.canonical);
          if ((HEADER_TAGS as readonly string[]).includes(tag.canonical)) headerTags.add(tag.canonical);
          if (isSignatureTag(tag.canonical)) {
            const r = merges.get(cell.ref);
            const span = r ? r.c2 - r.c1 + 1 : 1;
            if (span < 2) {
              signatureWarnings.add(
                `A célula ${cell.ref} da aba "${sheet.name}" tem espaço pequeno para a assinatura {${tag.raw}}. Use uma célula mesclada com pelo menos 2 colunas.`,
              );
            }
            if (stripped === '') {
              const key = `${sheet.name}|${cell.ref}|${tag.canonical}`;
              if (!seenSlots.has(key)) {
                seenSlots.add(key);
                const c1 = r?.c1 ?? cell.col;
                const c2 = r?.c2 ?? c1;
                const r1 = r?.r1 ?? cell.row;
                const r2 = r?.r2 ?? r1;
                let w = 0;
                for (let c = c1; c <= c2; c++) w += colEmu(metrics, c);
                let h = 0;
                for (let rr = r1; rr <= r2; rr++) h += rowEmu(metrics, rr);
                signatureSlots.push({
                  tag: tag.canonical as SignatureTag,
                  sheet: sheet.name,
                  cell: cell.ref,
                  mergeRef: r ? `${cell.ref}:${colLetter(r.c2)}${r.r2}` : cell.ref,
                  cols: c2 - c1 + 1,
                  rows: r2 - r1 + 1,
                  nativeWidth: Math.max(1, w),
                  nativeHeight: Math.max(1, h),
                });
              }
            }
          }
        } else {
          unknownMap.set(tag.canonical, suggestTag(tag.canonical));
        }
      }
    }
  }
  return {
    recognized: Array.from(recognized).sort(),
    unknown: Array.from(unknownMap.entries()).map(([tag, suggestion]) => ({ tag, suggestion })),
    itemTags: Array.from(itemTags),
    hasItemTags: itemTags.size > 0,
    signatureWarnings: Array.from(signatureWarnings),
    headerTags: Array.from(headerTags),
    signatureSlots,
  };
}

function isSignatureTag(canonical: string): boolean {
  return ['solicitante', 'autorizador', 'almoxarife', 'entregue_por', 'retirador'].includes(canonical);
}

export const DEFAULT_SIGNATURE_BOX: SignatureBox = { xPct: 5, yPct: 5, wPct: 90, hPct: 90 };

export function normalizeSignatureBox(box: Partial<SignatureBox> | null | undefined): SignatureBox {
  const n = (v: unknown, fallback: number) => {
    const x = typeof v === 'number' ? v : Number(v);
    return Number.isFinite(x) ? x : fallback;
  };
  const wPct = Math.min(100, Math.max(1, n(box?.wPct, DEFAULT_SIGNATURE_BOX.wPct)));
  const hPct = Math.min(100, Math.max(1, n(box?.hPct, DEFAULT_SIGNATURE_BOX.hPct)));
  const xPct = Math.min(100 - wPct, Math.max(0, n(box?.xPct, DEFAULT_SIGNATURE_BOX.xPct)));
  const yPct = Math.min(100 - hPct, Math.max(0, n(box?.yPct, DEFAULT_SIGNATURE_BOX.yPct)));
  return { xPct, yPct, wPct, hPct };
}

export function parseSignatureBoxes(raw: string | null | undefined): SignatureBoxes {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as Record<string, Partial<SignatureBox>>;
    const out: SignatureBoxes = {};
    for (const tag of ['solicitante', 'autorizador', 'almoxarife', 'entregue_por', 'retirador'] as SignatureTag[]) {
      if (parsed && parsed[tag]) out[tag] = normalizeSignatureBox(parsed[tag]);
    }
    return out;
  } catch {
    return {};
  }
}

function signatureForTag(canonical: string, ctx: LabelBuildContext): Uint8Array | null {
  if (canonical === 'solicitante') {
    return ctx.requesterMode === 'signature' ? ctx.requesterSignature ?? null : null;
  }
  if (canonical === 'autorizador') return ctx.authorizerSignature ?? null;
  if (canonical === 'almoxarife' || canonical === 'entregue_por') return ctx.clerkSignature ?? null;
  if (canonical === 'retirador') return ctx.requesterSignature ?? null;
  return null;
}

function requesterTextValue(ctx: LabelBuildContext): string {
  if (ctx.requesterMode === 'signature') return '';
  return (ctx.requesterText || ctx.requesterName || '').trim();
}

function requesterLegibleName(ctx: LabelBuildContext): string {
  const mode = ctx.requesterMode || '';
  if (mode === 'site' || mode === 'cost_center') return '';
  return (ctx.requesterName || ctx.requesterText || '').trim();
}

function originNames(ctx: LabelBuildContext): string {
  const names: string[] = [];
  for (const it of ctx.items) {
    const n = (it.warehouseName ?? '').trim();
    if (n && !names.includes(n)) names.push(n);
  }
  if (names.length === 0 && ctx.originWarehouse?.trim()) names.push(ctx.originWarehouse.trim());
  return names.join(' / ');
}

function num(v: number | null | undefined, decimals = 3): string {
  return formatNumberBr(v ?? 0, decimals);
}

function valueForTag(canonical: string, item: LabelItem | null, index: number, ctx: LabelBuildContext, total: number): string | number {
  const header = ctx.headerValues ?? {};
  const emissao = header.data_emissao || formatDateBr(ctx.issueDate ?? new Date());
  switch (canonical) {
    case 'data':
      return isoToBr(ctx.date);
    case 'deposito_origem':
      return originNames(ctx);
    case 'deposito_destino':
      return (ctx.destinationWarehouse ?? '').trim();
    case 'solicitante':
      return requesterTextValue(ctx);
    case 'solicitante_nome':
      return requesterLegibleName(ctx);
    case 'autorizador':
      return (ctx.authorizerName ?? '').trim();
    case 'autorizador_nome':
      return (ctx.authorizerName ?? '').trim();
    case 'almoxarife':
    case 'almoxarife_nome':
    case 'entregue_por':
      return (ctx.clerkName ?? '').trim();
    case 'retirador':
    case 'retirador_nome':
      return (ctx.requesterName ?? '').trim();
    case 'entregue_por_nome':
      return (ctx.clerkName ?? '').trim();
    case 'numero_documento':
      return (ctx.documentNumber ?? '').trim();
    case 'data_retirada':
      return isoToBr(ctx.date);
    case 'total':
      return roundTo(total, 2);
    case 'codigo_formulario':
      return (header.codigo_formulario ?? '').trim();
    case 'revisao':
      return (header.revisao ?? '').trim();
    case 'data_emissao':
      return emissao;
    case 'item':
      return item ? index + 1 : '';
    case 'codigo':
      return item ? item.code ?? '' : '';
    case 'descricao':
      return item ? item.description ?? '' : '';
    case 'qtd':
      return item ? roundTo(item.quantity ?? 0, 3) : '';
    case 'und':
      return item ? item.unit ?? '' : '';
    case 'centro_custo':
      return item ? item.costCenter ?? '' : '';
    case 'aplicacao':
      return item ? item.application ?? '' : '';
    case 'preco_unit':
      return item ? roundTo(item.unitPrice ?? 0, 2) : '';
    case 'preco_total':
      return item ? roundTo((item.quantity ?? 0) * (item.unitPrice ?? 0), 2) : '';
    default:
      return '';
  }
}

function isNumericTag(canonical: string): boolean {
  return ['total', 'item', 'qtd', 'preco_unit', 'preco_total'].includes(canonical);
}

function formatDateBr(d: Date): string {
  return `${pad2(d.getDate())}/${pad2(d.getMonth() + 1)}/${d.getFullYear()}`;
}

function inlineCellXml(ref: string, style: string, text: string, fontSize?: number): string {
  const s = style ? ` s="${style}"` : '';
  const rPr = fontSize ? `<rPr><sz val="${fontSize}"/></rPr>` : '';
  const inner = `<is>${rPr ? `<r>${rPr}<t xml:space="preserve">${escapeXml(text)}</t></r>` : `<t xml:space="preserve">${escapeXml(text)}</t>`}</is>`;
  return `<c r="${ref}"${s} t="inlineStr">${inner}</c>`;
}

function numberCellXml(ref: string, style: string, value: number): string {
  const s = style ? ` s="${style}"` : '';
  return `<c r="${ref}"${s}><v>${value}</v></c>`;
}

function blankCellXml(ref: string, style: string): string {
  const s = style ? ` s="${style}"` : '';
  return `<c r="${ref}"${s}/>`;
}

function styleOf(attrs: string): string {
  return /\bs="([^"]*)"/.exec(attrs)?.[1] ?? '';
}

function fontForRequester(text: string): number {
  const len = text.trim().length;
  if (len <= 14) return 13;
  if (len <= 22) return 12;
  if (len <= 32) return 11;
  if (len <= 44) return 10;
  if (len <= 58) return 9;
  return 8;
}

function ensurePageSetup(xml: string): string {
  if (!/<sheetPr\b/.test(xml)) {
    xml = xml.replace(/(<worksheet\b[^>]*>)/, '$1<sheetPr><pageSetUpPr fitToPage="1"/></sheetPr>');
  } else if (/<sheetPr\b[^>]*\/>/.test(xml)) {
    xml = xml.replace(/<sheetPr\b([^>]*)\/>/, '<sheetPr$1><pageSetUpPr fitToPage="1"/></sheetPr>');
  } else if (!/<pageSetUpPr\b/.test(xml)) {
    xml = xml.replace(/<sheetPr\b([^>]*)>/, '<sheetPr$1><pageSetUpPr fitToPage="1"/>');
  } else if (/<pageSetUpPr\b[^>]*\/>/.test(xml)) {
    xml = xml.replace(/<pageSetUpPr\b([^>]*)\/>/, (m, attrs: string) => {
      const a = attrs.replace(/\s*fitToPage="[^"]*"/g, '');
      return `<pageSetUpPr${a} fitToPage="1"/>`;
    });
  } else if (/<pageSetUpPr\b[^>]*>/.test(xml) && !/<pageSetUpPr\b[^>]*fitToPage="/.test(xml)) {
    xml = xml.replace(/<pageSetUpPr\b([^>]*)>/, '<pageSetUpPr$1 fitToPage="1">');
  }

  if (/<pageSetup\b[^>]*\/>/.test(xml)) {
    xml = xml.replace(/<pageSetup\b([^>]*)\/>/, (m, attrs: string) => {
      const a = attrs
        .replace(/\s*(paperSize|fitToWidth|fitToHeight)="[^"]*"/g, '')
        .trim();
      return `<pageSetup${a ? ` ${a}` : ''} paperSize="9" fitToWidth="1" fitToHeight="0"/>`;
    });
  } else if (!/<pageSetup\b/.test(xml)) {
    const tag = '<pageSetup paperSize="9" orientation="portrait" fitToWidth="1" fitToHeight="0"/>';
    const order = /<(?:headerFooter|rowBreaks|colBreaks|customProperties|cellWatches|ignoredErrors|smartTags|drawing|legacyDrawing|legacyDrawingHF|picture|oleObjects|controls|webPublishItems|tableParts|extLst)\b/.exec(xml);
    if (order && order.index !== undefined) xml = xml.slice(0, order.index) + tag + xml.slice(order.index);
    else xml = xml.replace('</worksheet>', `${tag}</worksheet>`);
  }
  return xml;
}

function pngSize(png: Uint8Array): { w: number; h: number } | null {
  if (png.length < 24) return null;
  const sig = [137, 80, 78, 71, 13, 10, 26, 10];
  for (let i = 0; i < sig.length; i++) if (png[i] !== sig[i]) return null;
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  const w = view.getUint32(16, false);
  const h = view.getUint32(20, false);
  if (!w || !h) return null;
  return { w, h };
}

interface SheetMetrics {
  colW: Map<number, number>;
  rowH: Map<number, number>;
}

function sheetMetrics(xml: string): SheetMetrics {
  const colW = new Map<number, number>();
  const rowH = new Map<number, number>();
  const cols = /<cols\b[^>]*>([\s\S]*?)<\/cols>/.exec(xml)?.[1] ?? '';
  for (const m of cols.matchAll(/<col\b([^>]*?)\/>/g)) {
    const attrs = m[1];
    const min = Number(/\bmin="(\d+)"/.exec(attrs)?.[1] ?? 0);
    const max = Number(/\bmax="(\d+)"/.exec(attrs)?.[1] ?? 0);
    if (!min || !max) continue;
    const hidden = /\bhidden="(?:1|true)"/.test(attrs);
    const width = Number(/\bwidth="([^"]+)"/.exec(attrs)?.[1] ?? 8.43);
    const px = hidden ? 0 : Math.max(0, Math.round(width * 7 + 5));
    const emu = px * 9525;
    for (let c = min; c <= Math.min(max, 16384); c++) colW.set(c, emu);
  }
  for (const m of xml.matchAll(/<row\b([^>]*?)>/g)) {
    const attrs = m[1];
    const r = Number(/\br="(\d+)"/.exec(attrs)?.[1] ?? 0);
    if (!r) continue;
    const hidden = /\bhidden="(?:1|true)"/.test(attrs);
    const ht = Number(/\bht="([^"]+)"/.exec(attrs)?.[1] ?? 15);
    rowH.set(r, hidden ? 0 : Math.max(0, Math.round(ht * 12700)));
  }
  return { colW, rowH };
}

function colEmu(metrics: SheetMetrics, col: number): number {
  return metrics.colW.get(col) ?? 609600;
}

function rowEmu(metrics: SheetMetrics, row: number): number {
  return metrics.rowH.get(row) ?? 190500;
}

interface OneCellBox {
  fromCol: number;
  fromRow: number;
  fromColOff: number;
  fromRowOff: number;
  cx: number;
  cy: number;
}

function fitSignatureBox(
  png: Uint8Array,
  c1: number,
  c2: number,
  r1: number,
  r2: number,
  metrics: SheetMetrics,
  box?: SignatureBox,
): OneCellBox | null {
  const dims = pngSize(png);
  if (!dims) return null;
  let areaW = 0;
  for (let c = c1; c <= c2; c++) areaW += colEmu(metrics, c);
  let areaH = 0;
  for (let r = r1; r <= r2; r++) areaH += rowEmu(metrics, r);
  if (areaW <= 0 || areaH <= 0) return null;
  const b = normalizeSignatureBox(box);
  const regionX = (areaW * b.xPct) / 100;
  const regionY = (areaH * b.yPct) / 100;
  const regionW = (areaW * b.wPct) / 100;
  const regionH = (areaH * b.hPct) / 100;
  const scale = Math.min(regionW / dims.w, regionH / dims.h);
  const cx = Math.max(1, Math.round(dims.w * scale));
  const cy = Math.max(1, Math.round(dims.h * scale));
  let left = Math.floor(regionX + (regionW - cx) / 2);
  let top = Math.floor(regionY + (regionH - cy) / 2);
  left = Math.max(0, Math.min(areaW - 1, left));
  top = Math.max(0, Math.min(areaH - 1, top));
  let fromCol = c1;
  while (fromCol < c2 && left >= colEmu(metrics, fromCol)) {
    left -= colEmu(metrics, fromCol);
    fromCol++;
  }
  let fromRow = r1;
  while (fromRow < r2 && top >= rowEmu(metrics, fromRow)) {
    top -= rowEmu(metrics, fromRow);
    fromRow++;
  }
  return {
    fromCol: fromCol - 1,
    fromRow: fromRow - 1,
    fromColOff: Math.max(0, Math.min(left, colEmu(metrics, fromCol))),
    fromRowOff: Math.max(0, Math.min(top, rowEmu(metrics, fromRow))),
    cx,
    cy,
  };
}

function ensureCenteredStyle(
  files: Record<string, Uint8Array>,
  style: string,
  cache: Map<string, string>,
): string {
  const idx = Number(style || '0');
  if (!Number.isInteger(idx) || idx < 0 || !files['xl/styles.xml']) return style;
  const key = String(idx);
  const cached = cache.get(key);
  if (cached !== undefined) return cached;
  const dec = new TextDecoder('utf-8');
  const enc = new TextEncoder();
  const ct = dec.decode(files['xl/styles.xml']);
  const blockM = /<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/.exec(ct);
  if (!blockM) return style;
  const xfs = blockM[1].match(/<xf\b[^>]*(?:\/>|>[\s\S]*?<\/xf>)/g) ?? [];
  if (!xfs[idx]) return style;
  let xf = xfs[idx];
  if (/\/>$/.test(xf)) xf = xf.replace(/\/>$/, '></xf>');
  if (!/\bapplyAlignment=/.test(xf)) xf = xf.replace(/^<xf\b/, '<xf applyAlignment="1"');
  if (/<alignment\b/.test(xf)) {
    xf = xf.replace(/<alignment\b([^>]*?)(?:\/>|>[\s\S]*?<\/alignment>)/, (m, attrs: string) => {
      const a = attrs.replace(/\s*horizontal="[^"]*"/g, '').trim();
      return `<alignment${a ? ` ${a}` : ''} horizontal="center"/>`;
    });
  } else {
    xf = xf.replace('</xf>', '<alignment horizontal="center"/></xf>');
  }
  const newIdx = xfs.length;
  const newBlock = blockM[0]
    .replace(/<cellXfs\b([^>]*)>/, (m, attrs: string) => {
      const a = /\bcount="\d+"/.test(attrs)
        ? attrs.replace(/\bcount="\d+"/, `count="${newIdx + 1}"`)
        : `${attrs} count="${newIdx + 1}"`;
      return `<cellXfs${a}>`;
    })
    .replace('</cellXfs>', `${xf}</cellXfs>`);
  const next = ct.slice(0, blockM.index) + newBlock + ct.slice(blockM.index + blockM[0].length);
  files['xl/styles.xml'] = enc.encode(next);
  const out = String(newIdx);
  cache.set(key, out);
  return out;
}

function shiftExistingDrawing(files: Record<string, Uint8Array>, sheetPath: string, lastItemRow: number, extra: number): void {
  if (extra <= 0) return;
  const dec = new TextDecoder('utf-8');
  const enc = new TextEncoder();
  const relsPath = sheetPath.replace(/([^/]+)$/, '_rels/$1.rels');
  if (!files[relsPath]) return;
  const rels = parseRelationships(dec.decode(files[relsPath]));
  const rel = rels.find((r) => /\/drawing$/.test(r.type));
  if (!rel) return;
  const drawingPath = resolveTarget(sheetPath.replace(/\/[^/]+$/, ''), rel.target);
  if (!files[drawingPath]) return;
  const xml = dec.decode(files[drawingPath]);
  // Drawing rows are zero-based; worksheet row N corresponds to index N-1.
  const next = xml.replace(/<xdr:twoCellAnchor\b[\s\S]*?<\/xdr:twoCellAnchor>|<xdr:oneCellAnchor\b[\s\S]*?<\/xdr:oneCellAnchor>/g, (anchor) =>
    anchor.replace(/(<xdr:(?:from|to)>[\s\S]*?<xdr:row>)(\d+)(<\/xdr:row>)/g, (m, pre: string, r: string, post: string) =>
      Number(r) + 1 > lastItemRow ? `${pre}${Number(r) + extra}${post}` : m,
    ),
  );
  if (next !== xml) files[drawingPath] = enc.encode(next);
}

interface LabelPlacement {
  anchor: Anchor;
  oneCell?: OneCellBox;
  png: Uint8Array;
  name?: string;
}

function addPlacementToFiles(
  files: Record<string, Uint8Array>,
  sheetPath: string,
  placements: LabelPlacement[],
): void {
  if (placements.length === 0) return;
  const dec = new TextDecoder('utf-8');
  const enc = new TextEncoder();
  const relsPath = sheetPath.replace(/([^/]+)$/, '_rels/$1.rels');
  let sheetRelsXml = files[relsPath]
    ? dec.decode(files[relsPath])
    : '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"></Relationships>';
  let contentTypes = dec.decode(files['[Content_Types].xml']);
  if (!/Extension="png"/i.test(contentTypes)) {
    contentTypes = contentTypes.replace('</Types>', '<Default Extension="png" ContentType="image/png"/></Types>');
  }
  let nextImageNum = 1;
  for (const key of Object.keys(files)) {
    const m = /^xl\/media\/image(\d+)\.[a-z0-9]+$/i.exec(key);
    if (m) nextImageNum = Math.max(nextImageNum, Number(m[1]) + 1);
  }
  let relNum = 1;
  for (const r of parseRelationships(sheetRelsXml)) {
    const m = /^rId(\d+)$/.exec(r.id);
    if (m) relNum = Math.max(relNum, Number(m[1]) + 1);
  }
  const existingRel = parseRelationships(sheetRelsXml).find((r) => /\/drawing$/.test(r.type));
  let drawingPath: string;
  let drawingXml: string;
  if (existingRel) {
    drawingPath = resolveTarget(sheetPath.replace(/\/[^/]+$/, ''), existingRel.target);
    drawingXml = files[drawingPath]
      ? dec.decode(files[drawingPath])
      : '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"></xdr:wsDr>';
  } else {
    let nextDrawingNum = 1;
    for (const key of Object.keys(files)) {
      const m = /^xl\/drawings\/drawing(\d+)\.xml$/.exec(key);
      if (m) nextDrawingNum = Math.max(nextDrawingNum, Number(m[1]) + 1);
    }
    drawingPath = `xl/drawings/drawing${nextDrawingNum}.xml`;
    drawingXml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"></xdr:wsDr>';
    const rid = `rId${relNum++}`;
    sheetRelsXml = sheetRelsXml.replace(
      '</Relationships>',
      `<Relationship Id="${rid}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/drawing" Target="../drawings/drawing${nextDrawingNum}.xml"/></Relationships>`,
    );
    files[relsPath] = enc.encode(sheetRelsXml);
    let sheetXml = dec.decode(files[sheetPath]);
    if (!/<drawing\b/.test(sheetXml)) {
      sheetXml = addDrawingRef(sheetXml, rid);
      files[sheetPath] = enc.encode(sheetXml);
    }
    contentTypes = contentTypes.replace(
      '</Types>',
      `<Override PartName="/${drawingPath}" ContentType="application/vnd.openxmlformats-officedocument.drawing+xml"/></Types>`,
    );
  }
  const drawingRelsPath = drawingPath.replace(/([^/]+)$/, '_rels/$1.rels');
  let drawingRelsXml = files[drawingRelsPath]
    ? dec.decode(files[drawingRelsPath])
    : '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"></Relationships>';
  let relCounter = 1;
  for (const r of parseRelationships(drawingRelsXml)) {
    const m = /^rId(\d+)$/.exec(r.id);
    if (m) relCounter = Math.max(relCounter, Number(m[1]) + 1);
  }
  let maxPicId = 1;
  for (const m of drawingXml.matchAll(/<xdr:cNvPr\b[^>]*\bid="(\d+)"/g)) maxPicId = Math.max(maxPicId, Number(m[1]));
  const existingNames = new Set<string>();
  for (const m of drawingXml.matchAll(/<xdr:cNvPr\b[^>]*\bname="([^"]*)"/g)) existingNames.add(decodeXml(m[1]));
  const anchors: string[] = [];
  placements.forEach((p, i) => {
    const imgPath = `xl/media/image${nextImageNum++}.png`;
    files[imgPath] = p.png;
    const rid = `rId${relCounter++}`;
    drawingRelsXml = drawingRelsXml.replace(
      '</Relationships>',
      `<Relationship Id="${rid}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/${imgPath.split('/').pop()}"/></Relationships>`,
    );
    let baseName = p.name || 'Assinatura';
    let name = baseName;
    let n = 2;
    while (existingNames.has(name)) name = `${baseName} ${n++}`;
    existingNames.add(name);
    anchors.push(anchorXmlWithName(p, rid, maxPicId + 1 + i, name));
  });
  drawingXml = drawingXml.replace('</xdr:wsDr>', `${anchors.join('')}</xdr:wsDr>`);
  files[drawingPath] = enc.encode(drawingXml);
  files[drawingRelsPath] = enc.encode(drawingRelsXml);
  files['[Content_Types].xml'] = enc.encode(contentTypes);
}

function anchorXmlWithName(p: LabelPlacement, relId: string, id: number, name: string): string {
  const pic = (cx = 0, cy = 0) =>
    `<xdr:pic><xdr:nvPicPr><xdr:cNvPr id="${id}" name="${escapeXml(name)}"/><xdr:cNvPicPr><a:picLocks noChangeAspect="1"/></xdr:cNvPicPr></xdr:nvPicPr>` +
    `<xdr:blipFill><a:blip r:embed="${relId}"/><a:stretch><a:fillRect/></a:stretch></xdr:blipFill>` +
    `<xdr:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></xdr:spPr>` +
    `</xdr:pic>`;
  if (p.oneCell) {
    const b = p.oneCell;
    return (
      `<xdr:oneCellAnchor editAs="oneCell">` +
      `<xdr:from><xdr:col>${b.fromCol}</xdr:col><xdr:colOff>${b.fromColOff}</xdr:colOff><xdr:row>${b.fromRow}</xdr:row><xdr:rowOff>${b.fromRowOff}</xdr:rowOff></xdr:from>` +
      `<xdr:ext cx="${b.cx}" cy="${b.cy}"/>` +
      pic(b.cx, b.cy) +
      `<xdr:clientData/></xdr:oneCellAnchor>`
    );
  }
  const a = p.anchor;
  const fco = a.fromColOff ?? 0;
  const fro = a.fromRowOff ?? 0;
  const tco = a.toColOff ?? 0;
  const tro = a.toRowOff ?? 0;
  return (
    `<xdr:twoCellAnchor editAs="oneCell">` +
    `<xdr:from><xdr:col>${a.fromCol}</xdr:col><xdr:colOff>${fco}</xdr:colOff><xdr:row>${a.fromRow}</xdr:row><xdr:rowOff>${fro}</xdr:rowOff></xdr:from>` +
    `<xdr:to><xdr:col>${a.toCol}</xdr:col><xdr:colOff>${tco}</xdr:colOff><xdr:row>${a.toRow}</xdr:row><xdr:rowOff>${tro}</xdr:rowOff></xdr:to>` +
    pic() +
    `<xdr:clientData/></xdr:twoCellAnchor>`
  );
}

interface RowTemplate {
  row: number;
  itemIndex: number | null;
}

export function fillTemplate(template: Uint8Array, ctx: LabelBuildContext): Uint8Array {
  const files = unzipSync(template) as Record<string, Uint8Array>;
  const dec = new TextDecoder('utf-8');
  const enc = new TextEncoder();
  const shared = extractSharedStrings(files['xl/sharedStrings.xml'] ? dec.decode(files['xl/sharedStrings.xml']) : '');
  const total = ctx.items.reduce((sum, it) => sum + (it.quantity ?? 0) * (it.unitPrice ?? 0), 0);
  const sheets = workbookSheets(files);
  for (const sheet of sheets) {
    if (!files[sheet.path]) continue;
    let xml = dec.decode(files[sheet.path]);
    let cells = parseSheetCells(xml, shared);
    // Find all item rows in original order.
    const itemRowSet = new Set<number>();
    for (const cell of cells) {
      if (!cell.text.includes('{')) continue;
      if (extractTagsFromText(cell.text).some((t) => (ITEM_TAGS as readonly string[]).includes(t.canonical))) {
        itemRowSet.add(cell.row);
      }
    }
    const itemRows = Array.from(itemRowSet).sort((a, b) => a - b);
    let extra = 0;
    let lastItemRow = 0;
    if (itemRows.length > 0) {
      lastItemRow = itemRows[itemRows.length - 1];
      const missing = Math.max(0, ctx.items.length - itemRows.length);
      if (missing > 0) {
        const expanded = expandItemRows(xml, lastItemRow, lastItemRow, 1 + missing);
        xml = expanded.xml;
        extra = expanded.extra;
        shiftExistingDrawing(files, sheet.path, lastItemRow, extra);
        cells = parseSheetCells(xml, shared);
      }
      // Build final list of item rows including cloned rows inserted right below the last template item row.
      for (let d = 1; d <= extra; d++) itemRows.push(lastItemRow + d);
    }
    const rowMap = new Map<number, number | null>();
    for (const r of itemRows) rowMap.set(r, null);
    itemRows.forEach((r, idx) => rowMap.set(r, idx < ctx.items.length ? idx : null));

    const merges = getMergeMap(xml);
    const metrics = sheetMetrics(xml);
    const centeredCache = new Map<string, string>();
    const placements: LabelPlacement[] = [];
    const replacements: { start: number; end: number; xml: string }[] = [];
    const re = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(xml))) {
      const attrs = m[1];
      const refM = /\br="([A-Z]+)(\d+)"/.exec(attrs);
      if (!refM) continue;
      const ref = `${refM[1]}${refM[2]}`;
      const inner = m[2] ?? '';
      const text = extractCellText(attrs, inner, shared);
      if (!text.includes('{') || !/\{[^{}]*\}/.test(text)) continue;
      const tags = extractTagsFromText(text);
      if (tags.length === 0) continue;
      const row = Number(refM[2]);
      const rowItemIdx = rowMap.has(row) ? rowMap.get(row)! : -1;
      const item = rowItemIdx !== null && rowItemIdx >= 0 ? ctx.items[rowItemIdx] ?? null : null;
      const style = styleOf(attrs);
      const stripped = text.replace(TAG_RE, '').replace(/[_\\\s\n\r]+/g, '');

      // Signature tag occupying the cell (possibly with underline): place image or shrink text centered.
      // Underlines stay as the signature line when an image is placed over them; text mode replaces them.
      const sigTag = tags.find((t) => isSignatureTag(t.canonical) && stripped === '');
      let handled = false;
      if (sigTag && stripped === '') {
        const png = signatureForTag(sigTag.canonical, ctx);
        const merge = merges.get(ref);
        if (png && png.length > 0) {
          const c1 = merge?.c1 ?? colIndex(refM[1]);
          const c2 = merge?.c2 ?? c1;
          const r1 = merge?.r1 ?? row;
          const r2 = merge?.r2 ?? r1;
          // Fit inside ~90% of the cell/merged area, centered, preserving aspect ratio.
          const colOff = 36576;
          const rowOff = 18288;
          const anchor: Anchor = {
            fromCol: c1 - 1,
            fromRow: r1 - 1,
            toCol: c2,
            toRow: r2,
            fromColOff: colOff,
            fromRowOff: rowOff,
            toColOff: -colOff,
            toRowOff: -rowOff,
          };
          const oneCell = fitSignatureBox(png, c1, c2, r1, r2, metrics, ctx.signatureBoxes?.[sigTag.canonical as SignatureTag]) ?? undefined;
          placements.push({ anchor, oneCell, png, name: `Assinatura ${sigTag.canonical}` });
          const remaining = text.replace(TAG_RE, '').replace(/^[\r\n]+|[\r\n]+$/g, '');
          replacements.push({
            start: m.index,
            end: m.index + m[0].length,
            xml: remaining.trim() ? inlineCellXml(ref, style, remaining) : blankCellXml(ref, style),
          });
          handled = true;
        } else if (sigTag.canonical === 'solicitante' && ctx.requesterMode !== 'signature') {
          const txt = requesterTextValue(ctx);
          const size = txt ? fontForRequester(txt) : undefined;
          const centerStyle = txt ? ensureCenteredStyle(files, style, centeredCache) : style;
          replacements.push({
            start: m.index,
            end: m.index + m[0].length,
            xml: txt ? inlineCellXml(ref, centerStyle, txt, size) : blankCellXml(ref, style),
          });
          handled = true;
        } else {
          const remaining = text.replace(TAG_RE, '').replace(/^[\r\n]+|[\r\n]+$/g, '');
          replacements.push({
            start: m.index,
            end: m.index + m[0].length,
            xml: remaining.trim() ? inlineCellXml(ref, style, remaining) : blankCellXml(ref, style),
          });
          handled = true;
        }
      }
      if (handled) continue;

      // Numeric-only cell (e.g. {qtd}, {preco_unit}, {total}, {item}).
      const single = tags.length === 1 && tags[0].raw === text.trim() && isNumericTag(tags[0].canonical);
      if (single) {
        const val = valueForTag(tags[0].canonical, item, rowItemIdx ?? 0, ctx, total);
        if (typeof val === 'number' && Number.isFinite(val)) {
          replacements.push({ start: m.index, end: m.index + m[0].length, xml: numberCellXml(ref, style, val) });
        } else {
          replacements.push({ start: m.index, end: m.index + m[0].length, xml: blankCellXml(ref, style) });
        }
        continue;
      }

      let result = text;
      for (const tag of tags) {
        const val = valueForTag(tag.canonical, item, rowItemIdx ?? 0, ctx, total);
        let formatted: string;
        if (typeof val === 'number') {
          if (tag.canonical === 'preco_unit' || tag.canonical === 'preco_total' || tag.canonical === 'total') {
            formatted = formatMoneyBr(val);
          } else if (tag.canonical === 'item') {
            formatted = String(val);
          } else {
            formatted = num(val, 3);
          }
        } else {
          formatted = val;
        }
        result = result.replace(`{${tag.raw}}`, () => formatted);
      }
      // Never leave unresolved tags behind.
      result = result.replace(TAG_RE, '');
      if (result.trim() === '') {
        replacements.push({ start: m.index, end: m.index + m[0].length, xml: blankCellXml(ref, style) });
      } else {
        replacements.push({ start: m.index, end: m.index + m[0].length, xml: inlineCellXml(ref, style, result) });
      }
    }
    // Apply replacements from the end so offsets stay valid.
    replacements.sort((a, b) => b.start - a.start);
    for (const r of replacements) xml = xml.slice(0, r.start) + r.xml + xml.slice(r.end);
    xml = ensurePageSetup(xml);
    files[sheet.path] = enc.encode(xml);
    addPlacementToFiles(files, sheet.path, placements);
  }
  removeCalcChainFromFiles(files);
  const wbKey = 'xl/workbook.xml';
  if (files[wbKey]) {
    let wb = dec.decode(files[wbKey]);
    if (/<calcPr\b/.test(wb)) {
      wb = wb.replace(/<calcPr\b([^>]*?)\/?>/, (m, attrs: string) => `<calcPr${attrs.replace(/\s*fullCalcOnLoad="[^"]*"/g, '')} fullCalcOnLoad="1"/>`);
    } else {
      wb = wb.replace('</workbook>', '<calcPr fullCalcOnLoad="1"/></workbook>');
    }
    files[wbKey] = enc.encode(wb);
  }
  // Re-check XMLs before zipping (validation handles structure).
  const bytes = zipSync(files, { level: 6 });
  validateXlsx(bytes);
  return bytes;
}

export function sampleContext(dateIso = toIsoDate(new Date())): LabelBuildContext {
  return {
    date: dateIso,
    issueDate: new Date(),
    originWarehouse: 'ALMOX CENTRAL',
    destinationWarehouse: 'OBRA NORTE',
    requesterName: 'Maria Souza',
    requesterMode: 'text',
    requesterText: 'Maria Souza',
    authorizerName: 'João Pereira',
    clerkName: 'Carlos Lima',
    items: [
      {
        code: '76170400010',
        description: 'CAMISA AZUL GOLA POLO MASC. TAM. 42',
        quantity: 234,
        unit: 'UN',
        costCenter: '29.10.38',
        application: 'REPOSIÇÃO',
        unitPrice: 89.9,
        warehouseName: 'ALMOX CENTRAL',
      },
    ],
    headerValues: defaultHeaderValues('requisition'),
  };
}

export function checkTemplateXml(xml: string, label: string): void {
  checkXml(xml, label);
}
