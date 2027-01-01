import { normalizeText } from './text';
import type { Operation, OperationItem, OperationType, SignatureKey, StockEntry } from './types';

export interface NameField {
  nameKey: 'requesterName' | 'authorizerName' | 'clerkName';
  sigKey: SignatureKey;
  label: string;
  hint: string;
}

export function nameFields(type: OperationType): NameField[] {
  if (type === 'manifest') {
    return [
      { nameKey: 'clerkName', sigKey: 'clerk', label: 'Entregue por', hint: 'Quem entrega o material' },
      { nameKey: 'requesterName', sigKey: 'requester', label: 'Retirado por', hint: 'Quem retira o material' },
    ];
  }
  return [
    { nameKey: 'requesterName', sigKey: 'requester', label: 'Solicitante', hint: 'Quem pede o material' },
    { nameKey: 'authorizerName', sigKey: 'authorizer', label: 'Autorizada por', hint: 'Quem autoriza a saída' },
    { nameKey: 'clerkName', sigKey: 'clerk', label: 'Almoxarife', hint: 'Quem entrega o material' },
  ];
}

export function normalizedRequesterMode(
  op: Pick<Operation, 'type' | 'requesterMode' | 'requesterSignature' | 'signatures'>,
): 'signature' | 'site' {
  if (op.type === 'manifest') return 'signature';
  const raw = op.requesterMode || '';
  if (raw === 'site' || raw === 'cost_center') return 'site';
  return 'signature';
}

export function hasRequesterSignature(
  op: Pick<Operation, 'requesterSignature' | 'signatures'>,
): boolean {
  return !!(op.requesterSignature || op.signatures?.requester);
}

export function requesterDisplay(
  op: Pick<Operation, 'type' | 'requesterMode' | 'requesterText' | 'requesterName' | 'requesterSignature' | 'signatures'>,
): string {
  if (op.type === 'manifest') return (op.requesterName ?? '').trim();
  if (normalizedRequesterMode(op) === 'site') return (op.requesterText || op.requesterName || '').trim();
  return (op.requesterName || op.requesterText || '').trim();
}

export function displayName(
  op: Pick<
    Operation,
    'type' | 'clerkName' | 'requesterName' | 'authorizerName' | 'requesterMode' | 'requesterText' | 'requesterSignature' | 'signatures'
  >,
): string {
  const req = requesterDisplay(op);
  if (req) return req;
  if (op.type !== 'manifest' && (op.requesterSignature || op.signatures?.requester)) return 'Solicitante (assinatura)';
  for (const f of nameFields(op.type)) {
    if (f.nameKey === 'requesterName') continue;
    const v = (op[f.nameKey] ?? '').trim();
    if (v) return v;
  }
  return '';
}

export function operationWarnings(_op: Operation): string[] {
  // C2: os campos obrigatórios são validados em validateForFinalize; os opcionais vazios não bloqueiam.
  return [];
}

export function isBlankItem(it: Pick<OperationItem, 'code' | 'description' | 'quantity' | 'unitPrice'>): boolean {
  return (
    !(it.code ?? '').trim() &&
    !(it.description ?? '').trim() &&
    !((it.quantity ?? 0) > 0) &&
    (it.unitPrice === null || it.unitPrice === undefined)
  );
}

export function validateForFinalize(op: Operation, stock?: StockEntry[]): string[] {
  const errors: string[] = [];
  const items = (op.items ?? []).filter((it) => !isBlankItem(it));
  if (items.length === 0) errors.push('Adicione ao menos um item.');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(op.operationDate || '')) errors.push('Informe uma data válida.');
  if (op.type === 'manifest') {
    for (const f of nameFields(op.type)) {
      if (!(op[f.nameKey] ?? '').trim()) errors.push(`Preencha o nome: ${f.label}.`);
    }
  } else {
    const mode = normalizedRequesterMode(op);
    if (mode === 'site') {
      if (!(op.requesterText || op.requesterName || '').trim()) errors.push('Solicitante: falta a obra.');
    } else {
      if (!(op.requesterName || op.requesterText || '').trim()) errors.push('Solicitante: falta o nome.');
      if (!hasRequesterSignature(op)) errors.push('Solicitante: falta a assinatura.');
    }
    if (!(op.clerkName ?? '').trim() && !op.signatures?.clerk) {
      errors.push('Almoxarife: falta o nome ou a assinatura.');
    }
  }
  if (op.type === 'withdrawal') {
    if (!op.originWarehouse.trim() && op.originScope !== 'all') errors.push('Escolha o depósito de origem.');
  }
  if (op.type === 'transfer') {
    if (!op.originWarehouse.trim() && op.originScope !== 'all') errors.push('Escolha o depósito de origem.');
    const dest = op.destinationWarehouse.trim();
    const hasCostCenter = items.some((it) => (it.costCenter ?? '').trim() !== '');
    if (!dest && !hasCostCenter) {
      errors.push('Informe o centro de custo/obra ou o depósito destino.');
    }
    if (dest && op.originWarehouse.trim() && normalizeText(op.originWarehouse) === normalizeText(dest)) {
      errors.push('O depósito de destino precisa ser diferente do da origem.');
    }
  }
  if (op.type === 'manifest') {
    if (!op.originWarehouse.trim()) errors.push('Informe o depósito emissor.');
    if (!op.destinationWarehouse.trim()) errors.push('Informe o depósito destino.');
  }
  const seenItems: OperationItem[] = [];
  for (const it of items) {
    const name = it.description.trim() || it.code.trim() || `posição ${it.position}`;
    if (isDuplicateItem(seenItems, it, op.type)) {
      errors.push(`Item ${it.position} (${name}): item repetido.`);
    }
    seenItems.push(it);
    if (!it.description.trim()) errors.push(`Item ${it.position}: informe a descrição.`);
    if (!(it.quantity > 0)) errors.push(`Item ${it.position} (${name}): a quantidade deve ser maior que zero.`);
    if (op.type === 'manifest') {
      if (it.unitPrice === null || it.unitPrice === undefined || !(it.unitPrice >= 0)) {
        errors.push(`Item ${it.position} (${name}): informe o preço unitário.`);
      }
    }
    if (op.type === 'withdrawal' || op.type === 'transfer') {
      if (!it.code.trim()) errors.push(`Item ${it.position}: código não informado.`);
      if (it.warehouseId === null) errors.push(`Item ${it.position} (${name}): depósito não identificado.`);
      if (stock && it.warehouseId !== null) {
        const s = stock.find((e) => e.code === it.code && e.warehouseId === it.warehouseId);
        if (!s) {
          errors.push(`Item ${it.position} (${it.code}): não está mais no estoque.`);
        } else if (it.quantity > s.quantity + 1e-9) {
          errors.push(`Item ${it.position} (${it.code}): quantidade maior que o saldo (${s.quantity}).`);
        }
      }
    }
  }
  return errors;
}

export function duplicateKey(it: Pick<OperationItem, 'code' | 'description' | 'warehouseId'>, type: OperationType): string {
  if (type === 'manifest') {
    const code = it.code.trim().toLowerCase();
    return code ? `c:${code}` : `d:${normalizeText(it.description)}`;
  }
  return `s:${it.code.trim().toLowerCase()}|${it.warehouseId ?? 'null'}`;
}

export function isDuplicateItem(existing: OperationItem[], candidate: Pick<OperationItem, 'code' | 'description' | 'warehouseId'>, type: OperationType): boolean {
  const key = duplicateKey(candidate, type);
  return existing.some((it) => duplicateKey(it, type) === key);
}

export function totalValue(items: OperationItem[]): number {
  return items.reduce((sum, it) => sum + (it.quantity || 0) * (it.unitPrice || 0), 0);
}
