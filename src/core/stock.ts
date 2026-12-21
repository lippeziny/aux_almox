import { roundTo } from './format';
import { normalizeText } from './text';
import type { Operation, OperationItem, StockChange, StockEntry, Warehouse } from './types';

export interface PlannedSet {
  code: string;
  warehouseId: number;
  before: number;
  after: number;
  existedBefore: boolean;
  description?: string;
  unit?: string;
  remove?: boolean;
}

export interface ApplyPlan {
  errors: string[];
  sets: PlannedSet[];
}

export interface RevertPlan {
  errors: string[];
  warnings: string[];
  sets: PlannedSet[];
}

function findEntry(stock: StockEntry[], code: string, warehouseId: number): StockEntry | undefined {
  return stock.find((s) => s.code === code && s.warehouseId === warehouseId);
}

export function sameWarehouseName(a: string, b: string): boolean {
  return normalizeText(a) === normalizeText(b);
}

export function resolveTransferDestination(
  operation: Pick<Operation, 'destinationWarehouse' | 'originWarehouse'>,
  warehouses: Warehouse[],
): Warehouse | null {
  const name = operation.destinationWarehouse ?? '';
  if (!name.trim()) return null;
  const originNorm = normalizeText(operation.originWarehouse ?? '');
  return (
    warehouses.find(
      (w) => w.managed && normalizeText(w.name) === normalizeText(name) && normalizeText(w.name) !== originNorm,
    ) ?? null
  );
}

function managedWarehouseById(warehouses: Warehouse[], id: number | null): Warehouse | null {
  if (id === null) return null;
  const w = warehouses.find((x) => x.id === id);
  return w?.managed ? w : null;
}

export function planApply(op: Operation, stock: StockEntry[], warehouses: Warehouse[]): ApplyPlan {
  const errors: string[] = [];
  const sets: PlannedSet[] = [];
  if (op.type === 'manifest') return { errors, sets };

  const destWarehouse = op.type === 'transfer' ? resolveTransferDestination(op, warehouses) : null;
  const seen = new Set<string>();
  for (let i = 0; i < op.items.length; i++) {
    const it: OperationItem = op.items[i];
    const label = `${it.code || it.description} (posição ${it.position || i + 1})`;
    if (it.warehouseId === null) {
      errors.push(`${label}: depósito não informado.`);
      continue;
    }
    const seenKey = `${it.code}\u0000${it.warehouseId}`;
    if (seen.has(seenKey)) {
      errors.push(`${label}: item repetido.`);
      continue;
    }
    seen.add(seenKey);
    const originWh = managedWarehouseById(warehouses, it.warehouseId);
    if (!originWh) {
      errors.push(`${label}: depósito fora da sua responsabilidade.`);
      continue;
    }
    const src = findEntry(stock, it.code, it.warehouseId);
    if (!src) {
      errors.push(`${label}: não está mais no estoque.`);
      continue;
    }
    if (op.type === 'withdrawal') {
      if (!(it.quantity > 0)) {
        errors.push(`${label}: quantidade inválida.`);
      } else if (src.quantity + 1e-9 < it.quantity) {
        errors.push(`${label}: saldo insuficiente (saldo ${src.quantity}, pedido ${it.quantity}).`);
      } else {
        sets.push({
          code: it.code,
          warehouseId: it.warehouseId,
          before: src.quantity,
          after: roundTo(src.quantity - it.quantity, 6),
          existedBefore: true,
          description: src.description,
          unit: src.unit,
        });
      }
    } else if (op.type === 'transfer') {
      if (!(it.quantity > 0)) {
        errors.push(`${label}: quantidade inválida.`);
        continue;
      }
      if (src.quantity + 1e-9 < it.quantity) {
        errors.push(`${label}: saldo insuficiente (saldo ${src.quantity}, pedido ${it.quantity}).`);
        continue;
      }
      const originName = op.originWarehouse?.trim() || originWh.name;
      const destName = (op.destinationWarehouse ?? '').trim();
      if (destName && sameWarehouseName(destName, originName)) {
        errors.push(`${label}: o depósito de destino é igual ao de origem.`);
        continue;
      }
      sets.push({
        code: it.code,
        warehouseId: it.warehouseId,
        before: src.quantity,
        after: roundTo(src.quantity - it.quantity, 6),
        existedBefore: true,
        description: src.description,
        unit: src.unit,
      });
      if (destWarehouse) {
        const dst = findEntry(stock, it.code, destWarehouse.id);
        if (dst) {
          sets.push({
            code: it.code,
            warehouseId: destWarehouse.id,
            before: dst.quantity,
            after: roundTo(dst.quantity + it.quantity, 6),
            existedBefore: true,
            description: dst.description,
            unit: dst.unit,
          });
        } else {
          sets.push({
            code: it.code,
            warehouseId: destWarehouse.id,
            before: 0,
            after: roundTo(it.quantity, 6),
            existedBefore: false,
            description: it.description || src.description,
            unit: it.unit || src.unit,
          });
        }
      }
    }
  }
  return { errors, sets };
}

export function planRevert(op: Operation, stock: StockEntry[], warehouses: Warehouse[]): RevertPlan {
  const errors: string[] = [];
  const warnings: string[] = [];
  const sets: PlannedSet[] = [];
  const effect = op.stockEffect;
  if (!effect || !Array.isArray(effect.changes) || effect.changes.length === 0) {
    return { errors: ['Esta operação não tem alteração de estoque registrada para reverter.'], warnings, sets };
  }
  for (const ch of effect.changes) {
    const cur = findEntry(stock, ch.code, ch.warehouseId);
    const whName = warehouses.find((w) => w.id === ch.warehouseId)?.name ?? ch.warehouseName ?? String(ch.warehouseId);
    const label = `${ch.code} em ${whName}`;
    const itemInfo = op.items.find((it) => it.code === ch.code && (it.warehouseId === ch.warehouseId || it.warehouseId === null));
    if (!cur) {
      if (ch.before > 0) {
        sets.push({
          code: ch.code,
          warehouseId: ch.warehouseId,
          before: 0,
          after: ch.before,
          existedBefore: false,
          description: itemInfo?.description ?? ch.code,
          unit: itemInfo?.unit ?? '',
        });
        warnings.push(`${label}: o item não existia mais no estoque e foi recriado com o saldo anterior.`);
      } else {
        warnings.push(`${label}: o item não existe mais no estoque.`);
      }
      continue;
    }
    if (Math.abs(cur.quantity - ch.after) > 1e-6) {
      warnings.push(`${label}: o saldo mudou depois da operação (estava ${ch.after} e agora está ${cur.quantity}). O saldo anterior será restaurado.`);
    }
    if (ch.existedBefore === false && ch.before === 0) {
      sets.push({
        code: ch.code,
        warehouseId: ch.warehouseId,
        before: cur.quantity,
        after: 0,
        existedBefore: true,
        remove: true,
      });
    } else {
      sets.push({
        code: ch.code,
        warehouseId: ch.warehouseId,
        before: cur.quantity,
        after: ch.before,
        existedBefore: true,
        description: cur.description,
        unit: cur.unit,
      });
    }
  }
  return { errors, warnings, sets };
}

export function toStockChanges(sets: PlannedSet[], names: Map<number, string>): StockChange[] {
  return sets.map((s) => ({
    code: s.code,
    warehouseId: s.warehouseId,
    warehouseName: names.get(s.warehouseId) ?? String(s.warehouseId),
    before: s.before,
    after: s.after,
    existedBefore: s.existedBefore,
  }));
}
