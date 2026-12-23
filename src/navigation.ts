import type { ImportKind, SignatureKey } from './core/types';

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
  Result: { opId: number };
  History: undefined;
  OperationDetail: { opId: number };
};
