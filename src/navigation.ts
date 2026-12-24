import type { ImportKind, SignatureKey, TemplateKind } from './core/types';

export type ImportMode = ImportKind | 'both';

export type RootStackParamList = {
  Home: undefined;
  Settings: undefined;
  Warehouses: undefined;
  Sites: undefined;
  LabelsList: undefined;
  Templates: undefined;
  Import: { kind: ImportMode };
  Operation: { opId: number };
  Closing: { opId: number };
  Signature: { opId: number; sigKey: SignatureKey; title: string; subtitle?: string };
  SignatureLayout: { kind: TemplateKind; customId?: number };
  Result: { opId: number };
  History: undefined;
  OperationDetail: { opId: number };
};
