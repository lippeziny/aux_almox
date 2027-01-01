import { normalizeText } from './text';
import type { Warehouse } from './types';

/** Setting marcado quando a configuração inicial foi concluída. */
export const SETUP_DONE_KEY = 'initial_setup_done';

export type SetupStepId =
  | 'welcome'
  | 'name'
  | 'signature'
  | 'stock'
  | 'sites'
  | 'sap'
  | 'templates'
  | 'defaults'
  | 'review';

export interface SetupStep {
  id: SetupStepId;
  title: string;
  stepLabel: string;
}

export const SETUP_STEPS: SetupStep[] = [
  { id: 'welcome', title: 'Boas-vindas', stepLabel: 'Início' },
  { id: 'name', title: 'Seu nome', stepLabel: 'Nome' },
  { id: 'signature', title: 'Assinatura padrão', stepLabel: 'Assinatura' },
  { id: 'stock', title: 'Estoque e depósitos', stepLabel: 'Depósitos' },
  { id: 'sites', title: 'Obras e centros de custo', stepLabel: 'Obras' },
  { id: 'sap', title: 'Base SAP', stepLabel: 'Base SAP' },
  { id: 'templates', title: 'Modelos Excel', stepLabel: 'Modelos' },
  { id: 'defaults', title: 'Valores padrão', stepLabel: 'Padrões' },
  { id: 'review', title: 'Revisão', stepLabel: 'Revisão' },
];

/** Nome curto para listas, buscas e seleção: apelido quando existe, senão o nome oficial. */
export function warehouseLabel(w: Pick<Warehouse, 'name' | 'nickname'>): string {
  const nick = (w.nickname ?? '').trim();
  return nick || w.name;
}

export function validateSetupName(name: string): string | null {
  return name.trim() ? null : 'Informe seu nome para continuar.';
}

export type SetupWarehouseIssueKind = 'no_managed' | 'missing_nickname' | 'duplicate_nickname';

export interface SetupWarehouseIssue {
  kind: SetupWarehouseIssueKind;
  warehouseId?: number;
  message: string;
}

export function checkSetupWarehouses(
  warehouses: Pick<Warehouse, 'id' | 'name' | 'nickname' | 'managed' | 'active'>[],
): SetupWarehouseIssue[] {
  const managed = warehouses.filter((w) => w.managed && w.active);
  const issues: SetupWarehouseIssue[] = [];
  if (managed.length === 0) {
    issues.push({ kind: 'no_managed', message: 'Marque ao menos um depósito sob sua responsabilidade.' });
  }
  const seen = new Map<string, number>();
  for (const w of managed) {
    const nick = (w.nickname ?? '').trim();
    if (!nick) {
      issues.push({ kind: 'missing_nickname', warehouseId: w.id, message: `Dê um apelido para “${w.name}”.` });
      continue;
    }
    const key = normalizeText(nick);
    if (seen.has(key)) {
      issues.push({
        kind: 'duplicate_nickname',
        warehouseId: w.id,
        message: `O apelido “${nick}” já está em uso em outro depósito.`,
      });
    } else {
      seen.set(key, w.id);
    }
  }
  return issues;
}
