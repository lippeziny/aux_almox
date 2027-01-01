// cost center matching: search by code or name; the column always shows the code
import { normalizeText } from './text';
import type { CostCenter } from './types';

const codeOf = (c: CostCenter): string => (c.code || c.name || '').trim();
const nameOf = (c: CostCenter): string => (c.description || '').trim();

export function matchCostCenters(list: CostCenter[], query: string, limit = 12): CostCenter[] {
  const q = normalizeText(query);
  const scored: { center: CostCenter; rank: number; code: string }[] = [];
  for (const c of list) {
    const code = normalizeText(codeOf(c));
    const name = normalizeText(nameOf(c));
    const alt = normalizeText(c.name || '');
    let rank = -1;
    if (!q) rank = 4;
    else if (code === q) rank = 0;
    else if (code.startsWith(q)) rank = 1;
    else if (code.includes(q)) rank = 2;
    else if (name.includes(q) || alt.includes(q)) rank = 3;
    if (rank >= 0) scored.push({ center: c, rank, code });
  }
  scored.sort(
    (a, b) =>
      a.rank - b.rank ||
      a.code.localeCompare(b.code, 'pt-BR', { numeric: true, sensitivity: 'base' }),
  );
  return scored.slice(0, limit).map((s) => s.center);
}

export function resolveCostCenterValue(list: CostCenter[], raw: string): string {
  const clean = (raw ?? '').trim();
  if (!clean) return '';
  const q = normalizeText(clean);
  const byCode = list.find((c) => normalizeText(codeOf(c)) === q);
  if (byCode) return codeOf(byCode);
  const byName = list.find(
    (c) => normalizeText(nameOf(c)) === q || normalizeText(c.name || '') === q,
  );
  if (byName) return codeOf(byName);
  return clean;
}
