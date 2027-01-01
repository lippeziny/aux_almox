import type { OperationType, SignatureTag, TemplateKind, TemplateLabels } from './types';

export type DocumentColumnKey =
  | 'item'
  | 'code'
  | 'description'
  | 'quantity'
  | 'unit'
  | 'costCenter'
  | 'application'
  | 'unitPrice'
  | 'lineTotal';

export type DocumentHeaderKey = 'date' | 'origin' | 'destination';

export type DocumentFooterKey = 'requester' | 'authorizer' | 'clerk' | 'deliveredBy' | 'receivedBy';

export interface DocumentColumnDef {
  key: DocumentColumnKey;
  tag: string;
  label: string;
  numeric: boolean;
}

export interface DocumentHeaderField {
  key: DocumentHeaderKey;
  tag: string;
  label: string;
}

export interface DocumentFooterArea {
  key: DocumentFooterKey;
  tag: SignatureTag;
  nameTag: string | null;
  nameKey: 'requesterName' | 'authorizerName' | 'clerkName';
  label: string;
}

export interface DocumentLayout {
  kind: TemplateKind;
  columns: DocumentColumnDef[];
  header: DocumentHeaderField[];
  footer: DocumentFooterArea[];
  hasTotal: boolean;
  fromLabels: boolean;
}

const COLUMN_DEFS: Record<string, DocumentColumnDef> = {
  item: { key: 'item', tag: 'item', label: '#', numeric: true },
  codigo: { key: 'code', tag: 'codigo', label: 'Código', numeric: false },
  descricao: { key: 'description', tag: 'descricao', label: 'Descrição', numeric: false },
  qtd: { key: 'quantity', tag: 'qtd', label: 'Qtd', numeric: true },
  und: { key: 'unit', tag: 'und', label: 'Und', numeric: false },
  centro_custo: { key: 'costCenter', tag: 'centro_custo', label: 'Centro de custo', numeric: false },
  aplicacao: { key: 'application', tag: 'aplicacao', label: 'Aplicação', numeric: false },
  preco_unit: { key: 'unitPrice', tag: 'preco_unit', label: 'Preço unit.', numeric: true },
  preco_total: { key: 'lineTotal', tag: 'preco_total', label: 'Preço total', numeric: true },
};

const HEADER_BY_KEY: Record<DocumentHeaderKey, DocumentHeaderField> = {
  date: { key: 'date', tag: 'data', label: 'Data' },
  origin: { key: 'origin', tag: 'deposito_origem', label: 'Depósito de origem' },
  destination: { key: 'destination', tag: 'deposito_destino', label: 'Depósito destino' },
};

const HEADER_ORDER: DocumentHeaderKey[] = ['date', 'origin', 'destination'];

const FOOTER_DEFS: { tag: SignatureTag; nameTag: string; nameKey: DocumentFooterArea['nameKey']; label: string }[] = [
  { tag: 'solicitante', nameTag: 'solicitante_nome', nameKey: 'requesterName', label: 'Solicitante' },
  { tag: 'autorizador', nameTag: 'autorizador_nome', nameKey: 'authorizerName', label: 'Autorizada por' },
  { tag: 'almoxarife', nameTag: 'almoxarife_nome', nameKey: 'clerkName', label: 'Almoxarife' },
  { tag: 'entregue_por', nameTag: 'entregue_por_nome', nameKey: 'clerkName', label: 'Entregue por' },
  { tag: 'retirador', nameTag: 'retirador_nome', nameKey: 'requesterName', label: 'Retirado por' },
];

export function templateKindForType(type: OperationType): TemplateKind {
  return type === 'manifest' ? 'manifest' : 'requisition';
}

function defaultColumns(type: OperationType): DocumentColumnDef[] {
  const tags =
    type === 'manifest'
      ? ['item', 'descricao', 'qtd', 'und', 'preco_unit', 'preco_total']
      : ['item', 'codigo', 'descricao', 'qtd', 'und', 'centro_custo', 'aplicacao'];
  return tags.map((t) => COLUMN_DEFS[t]);
}

function defaultHeader(type: OperationType): DocumentHeaderField[] {
  const keys: DocumentHeaderKey[] = type === 'withdrawal' ? ['date', 'origin'] : ['date', 'origin', 'destination'];
  return keys.map((k) => HEADER_BY_KEY[k]);
}

function defaultFooter(type: OperationType): DocumentFooterArea[] {
  const tags: SignatureTag[] =
    type === 'manifest' ? ['entregue_por', 'retirador'] : ['solicitante', 'autorizador', 'almoxarife'];
  return tags.map((tag) => {
    const def = FOOTER_DEFS.find((d) => d.tag === tag)!;
    return { key: keyForFooterTag(tag), tag, nameTag: def.nameTag, nameKey: def.nameKey, label: def.label };
  });
}

function keyForFooterTag(tag: SignatureTag): DocumentFooterKey {
  switch (tag) {
    case 'solicitante':
      return 'requester';
    case 'autorizador':
      return 'authorizer';
    case 'almoxarife':
      return 'clerk';
    case 'entregue_por':
      return 'deliveredBy';
    default:
      return 'receivedBy';
  }
}

/**
 * Deriva o layout da folha (colunas, campos do cabeçalho, áreas de assinatura e total)
 * das etiquetas do modelo ativo. Sem etiquetas, usa o modelo padrão do tipo.
 */
export function deriveDocumentLayout(labels: TemplateLabels | null | undefined, type: OperationType): DocumentLayout {
  const kind = templateKindForType(type);
  const recognized = new Set(labels?.recognized ?? []);
  const fromLabels = recognized.size > 0;

  let columns: DocumentColumnDef[];
  if (fromLabels && labels && labels.itemTags.length > 0) {
    columns = labels.itemTags.map((t) => COLUMN_DEFS[t]).filter((d): d is DocumentColumnDef => !!d);
  } else {
    columns = defaultColumns(type);
  }

  let header: DocumentHeaderField[];
  if (fromLabels) {
    header = HEADER_ORDER.map((k) => HEADER_BY_KEY[k])
      .filter((d) => recognized.has(d.tag))
      .filter((d) => d.key !== 'destination' || type !== 'withdrawal');
  } else {
    header = defaultHeader(type);
  }

  let footer: DocumentFooterArea[];
  if (fromLabels) {
    const slotOrder = new Map<string, number>();
    (labels?.signatureSlots ?? []).forEach((slot, index) => {
      if (!slotOrder.has(slot.tag)) slotOrder.set(slot.tag, index);
    });
    footer = FOOTER_DEFS.filter((d) => recognized.has(d.tag))
      .slice()
      .sort((a, b) => (slotOrder.get(a.tag) ?? 99) - (slotOrder.get(b.tag) ?? 99))
      .map((d) => ({
        key: keyForFooterTag(d.tag),
        tag: d.tag,
        nameTag: recognized.has(d.nameTag) ? d.nameTag : null,
        nameKey: d.nameKey,
        label: d.label,
      }));
  } else {
    footer = defaultFooter(type);
  }

  const hasTotal = fromLabels ? recognized.has('total') : kind === 'manifest';

  return { kind, columns, header, footer, hasTotal, fromLabels };
}

export const DOCUMENT_NUMBER_PREFIX: Record<OperationType, string> = {
  withdrawal: 'BX',
  transfer: 'TR',
  manifest: 'RM',
};

export function formatDocumentNumber(type: OperationType, year: number, sequence: number): string {
  const prefix = DOCUMENT_NUMBER_PREFIX[type];
  const seq = Math.max(0, Math.floor(sequence));
  return `${prefix}-${year}-${String(seq).padStart(6, '0')}`;
}

export function documentNumberYear(operationDate: string, fallback: Date = new Date()): number {
  const m = /^(\d{4})-\d{2}-\d{2}/.exec((operationDate ?? '').trim());
  if (m) {
    const y = Number(m[1]);
    if (y >= 1900 && y <= 9999) return y;
  }
  return fallback.getFullYear();
}
