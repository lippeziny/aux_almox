// pure history helpers: sorting and number search over Operation lists
import type { Operation, OperationStatus, OperationType } from './types';
import { requesterDisplay } from './validation';

export type HistorySortKey = 'number' | 'type' | 'date' | 'status' | 'items' | 'requester';
export type SortDir = 'asc' | 'desc';

const STATUS_RANK: Record<OperationStatus, number> = {
  draft: 0,
  finalized: 1,
  sent_printed: 2,
  cancelled: 3,
};

const TYPE_RANK: Record<OperationType, number> = {
  withdrawal: 0,
  transfer: 1,
  manifest: 2,
};

export function historySortValue(op: Operation, key: HistorySortKey): string | number {
  switch (key) {
    case 'number':
      return (op.documentNumber ?? '').toLowerCase();
    case 'type':
      return TYPE_RANK[op.type];
    case 'date':
      return op.operationDate;
    case 'status':
      return STATUS_RANK[op.status];
    case 'items':
      return op.itemCount ?? op.items.length;
    case 'requester':
      return requesterDisplay(op).toLowerCase();
  }
}

export function sortHistoryOps(ops: Operation[], key: HistorySortKey, dir: SortDir): Operation[] {
  const sign = dir === 'asc' ? 1 : -1;
  return ops
    .slice()
    .sort((a, b) => {
      const va = historySortValue(a, key);
      const vb = historySortValue(b, key);
      if (va < vb) return -sign;
      if (va > vb) return sign;
      if (a.operationDate !== b.operationDate) return a.operationDate < b.operationDate ? 1 : -1;
      return b.id - a.id;
    });
}

export function filterHistoryByNumber(ops: Operation[], query: string): Operation[] {
  const q = query.trim().toLowerCase();
  if (!q) return ops;
  return ops.filter((op) => (op.documentNumber ?? '').toLowerCase().includes(q));
}
