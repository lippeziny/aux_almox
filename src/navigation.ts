import type { ImportKind, SignatureKey } from './core/types';

export type RootStackParamList = {
  Home: undefined;
  Settings: undefined;
  Warehouses: undefined;
  Templates: undefined;
  Import: { kind: ImportKind };
  Operation: { opId: number };
  Closing: { opId: number };
  Signature: { opId: number; sigKey: SignatureKey; title: string; subtitle?: string };
  Result: { opId: number };
  History: undefined;
  OperationDetail: { opId: number };
};
