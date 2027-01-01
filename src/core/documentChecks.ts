import type { DocumentColumnKey, DocumentFooterKey } from './documentLayout';
import { normalizeText } from './text';
import type { Operation, OperationItem, StockEntry, Warehouse } from './types';
import { duplicateKey, hasRequesterSignature, isBlankItem, nameFields, normalizedRequesterMode } from './validation';

export { isBlankItem };

export type IssueField = 'date' | 'origin' | 'destination' | 'requester' | 'authorizer' | 'clerk' | 'deliveredBy' | 'receivedBy';

export type IssueTarget =
  | { kind: 'field'; field: IssueField }
  | { kind: 'cell'; row: number; column: DocumentColumnKey };

export interface DocumentIssue {
  message: string;
  severity: 'error' | 'warn';
  target: IssueTarget;
}

export type RowSignal = 'none' | 'ok' | 'warn' | 'error';

export interface RowStatus {
  index: number;
  signal: RowSignal;
  issues: DocumentIssue[];
}

export interface DocumentCheck {
  rows: RowStatus[];
  issues: DocumentIssue[];
  errors: number;
  warns: number;
  total: number;
}

function footerFieldForName(nameKey: 'requesterName' | 'authorizerName' | 'clerkName', type: Operation['type']): IssueField {
  if (type === 'manifest') return nameKey === 'clerkName' ? 'deliveredBy' : 'receivedBy';
  if (nameKey === 'clerkName') return 'clerk';
  if (nameKey === 'authorizerName') return 'authorizer';
  return 'requester';
}

function findStock(stock: StockEntry[] | null | undefined, code: string, warehouseId: number | null): StockEntry | null {
  if (!stock || warehouseId === null) return null;
  const key = code.trim().toLowerCase();
  return stock.find((e) => e.code.trim().toLowerCase() === key && e.warehouseId === warehouseId) ?? null;
}

function choseSpecificOrigin(op: Operation): Warehouse['id'] | null | undefined {
  const scope = op.originScope ?? 'all';
  if (!op.originWarehouse.trim() && scope === 'all') return undefined;
  if (scope !== 'all') {
    const n = Number(scope);
    return Number.isFinite(n) ? n : null;
  }
  return undefined;
}

export function checkItem(
  op: Operation,
  it: OperationItem,
  index: number,
  stock: StockEntry[] | null | undefined,
  warehouses: Warehouse[] = [],
  priorItems: OperationItem[] = [],
): RowStatus {
  if (isBlankItem(it)) return { index, signal: 'none', issues: [] };

  const pos = index + 1;
  const name = it.description.trim() || it.code.trim() || `posição ${pos}`;
  const issues: DocumentIssue[] = [];
  const push = (severity: DocumentIssue['severity'], message: string, column: DocumentColumnKey) =>
    issues.push({ message, severity, target: { kind: 'cell', row: index, column } });

  if (priorItems.some((p) => duplicateKey(p, op.type) === duplicateKey(it, op.type))) {
    push('error', `Item ${pos} (${name}): item repetido.`, 'code');
  }
  if (!it.description.trim()) push('error', `Item ${pos}: informe a descrição.`, 'description');
  if (!((it.quantity ?? 0) > 0)) push('error', `Item ${pos} (${name}): a quantidade deve ser maior que zero.`, 'quantity');

  if (op.type === 'manifest') {
    if (it.unitPrice === null || it.unitPrice === undefined || !(it.unitPrice >= 0)) {
      push('error', `Item ${pos} (${name}): informe o preço unitário.`, 'unitPrice');
    }
  } else {
    if (!it.code.trim()) push('error', `Item ${pos}: código não informado.`, 'code');
    if (it.warehouseId === null) push('error', `Item ${pos} (${name}): depósito não identificado.`, 'code');
    if (stock) {
      const s = it.warehouseId !== null ? findStock(stock, it.code, it.warehouseId) : null;
      if (it.warehouseId !== null) {
        if (!s) {
          push('error', `Item ${pos} (${it.code}): item não encontrado no estoque.`, 'code');
        } else if (it.quantity > s.quantity + 1e-9) {
          push('error', `Item ${pos} (${it.code}): quantidade maior que o saldo (${s.quantity}).`, 'quantity');
        } else if (s.quantity > 0 && Math.abs(it.quantity - s.quantity) <= 1e-9) {
          push('warn', `Item ${pos} (${it.code}): quantidade igual ao saldo inteiro (${s.quantity}).`, 'quantity');
        }
      }
    }
    const originId = choseSpecificOrigin(op);
    if (originId && it.warehouseId !== null && it.warehouseId !== originId) {
      const originName = warehouses.find((w) => w.id === originId)?.name ?? String(originId);
      push('warn', `Item ${pos} (${it.code}): está em outro depósito que o escolhido (${originName}).`, 'code');
    }
  }

  if (it.source === 'sap') {
    push('warn', `Item ${pos} (${it.code || name}): item só na Base SAP.`, 'code');
  }

  const transferWithoutPlace =
    op.type === 'transfer' && !(it.costCenter ?? '').trim() && !op.destinationWarehouse.trim();
  if (transferWithoutPlace && !issues.some((i) => i.severity === 'error')) {
    // O erro é da operação (mostrado uma vez em Verificar); a linha só acende vermelha.
    return { index, signal: 'error', issues };
  }
  if (transferWithoutPlace) return { index, signal: 'error', issues };

  const signal: RowSignal = issues.some((i) => i.severity === 'error')
    ? 'error'
    : issues.some((i) => i.severity === 'warn')
      ? 'warn'
      : 'ok';
  return { index, signal, issues };
}

export function checkDocument(
  op: Operation,
  stock: StockEntry[] | null | undefined,
  warehouses: Warehouse[] = [],
): DocumentCheck {
  const issues: DocumentIssue[] = [];
  const field = (severity: DocumentIssue['severity'], message: string, f: IssueField) =>
    issues.push({ severity, message, target: { kind: 'field', field: f } });

  const items = op.items ?? [];
  if (!items.some((it) => !isBlankItem(it))) {
    issues.push({ severity: 'error', message: 'Adicione ao menos um item.', target: { kind: 'cell', row: 0, column: 'code' } });
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(op.operationDate || '')) field('error', 'Informe uma data válida.', 'date');

  if (op.type === 'manifest') {
    for (const f of nameFields(op.type)) {
      if (!(op[f.nameKey] ?? '').trim()) field('error', `Preencha o nome: ${f.label}.`, footerFieldForName(f.nameKey, op.type));
    }
  } else {
    const mode = normalizedRequesterMode(op);
    if (mode === 'site') {
      if (!(op.requesterText || op.requesterName || '').trim()) field('error', 'Solicitante: falta a obra.', 'requester');
    } else {
      if (!(op.requesterName || op.requesterText || '').trim()) field('error', 'Solicitante: falta o nome.', 'requester');
      if (!hasRequesterSignature(op)) field('error', 'Solicitante: falta a assinatura.', 'requester');
    }
    if (!(op.clerkName ?? '').trim() && !op.signatures?.clerk) {
      field('error', 'Almoxarife: falta o nome ou a assinatura.', 'clerk');
    }
  }

  if (op.type === 'withdrawal') {
    if (!op.originWarehouse.trim() && op.originScope !== 'all') field('error', 'Escolha o depósito de origem.', 'origin');
  }
  if (op.type === 'transfer') {
    if (!op.originWarehouse.trim() && op.originScope !== 'all') field('error', 'Escolha o depósito de origem.', 'origin');
    const dest = op.destinationWarehouse.trim();
    const hasCostCenter = items.some((it) => (it.costCenter ?? '').trim() !== '');
    if (!dest && !hasCostCenter) field('error', 'Informe o centro de custo/obra ou o depósito destino.', 'destination');
    if (dest && op.originWarehouse.trim() && normalizeText(op.originWarehouse) === normalizeText(dest)) {
      field('error', 'O depósito de destino precisa ser diferente do da origem.', 'destination');
    }
  }
  if (op.type === 'manifest') {
    if (!op.originWarehouse.trim()) field('error', 'Informe o depósito emissor.', 'origin');
    if (!op.destinationWarehouse.trim()) field('error', 'Informe o depósito destino.', 'destination');
  }

  const rows: RowStatus[] = [];
  for (let i = 0; i < items.length; i++) {
    const row = checkItem(op, items[i], i, stock, warehouses, items.slice(0, i));
    rows.push(row);
    issues.push(...row.issues);
  }

  const total = items.reduce((sum, it) => sum + (it.quantity || 0) * (it.unitPrice || 0), 0);
  return {
    rows,
    issues,
    errors: issues.filter((i) => i.severity === 'error').length,
    warns: issues.filter((i) => i.severity === 'warn').length,
    total,
  };
}

export function footerKeyForIssueField(field: IssueField): DocumentFooterKey | null {
  if (field === 'requester') return 'requester';
  if (field === 'authorizer') return 'authorizer';
  if (field === 'clerk') return 'clerk';
  if (field === 'deliveredBy') return 'deliveredBy';
  if (field === 'receivedBy') return 'receivedBy';
  return null;
}
