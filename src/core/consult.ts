// grouping of stock search results by item code for the home stock consult
import type { SearchResult } from './types';

export interface StockBalanceRow {
  warehouseId: number | null;
  warehouseName: string;
  quantity: number;
  unit: string;
}

export interface StockConsultGroup {
  code: string;
  description: string;
  unit: string;
  total: number;
  balances: StockBalanceRow[];
}

export function groupStockConsult(rows: SearchResult[]): StockConsultGroup[] {
  const map = new Map<string, StockConsultGroup>();
  for (const r of rows) {
    if (r.source !== 'stock') continue;
    const key = r.code.trim().toLowerCase();
    let g = map.get(key);
    if (!g) {
      g = { code: r.code, description: r.description, unit: r.unit, total: 0, balances: [] };
      map.set(key, g);
    }
    const qty = r.quantity ?? 0;
    g.total += qty;
    g.balances.push({
      warehouseId: r.warehouseId,
      warehouseName: r.warehouseName,
      quantity: qty,
      unit: r.unit,
    });
  }
  const groups = Array.from(map.values());
  for (const g of groups) {
    g.balances.sort((a, b) => a.warehouseName.localeCompare(b.warehouseName, 'pt-BR'));
  }
  groups.sort((a, b) => a.code.localeCompare(b.code, 'pt-BR', { sensitivity: 'base' }));
  return groups;
}
