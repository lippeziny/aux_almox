import type { ImportKind, SignatureKey, TemplateKind } from './core/types';

export type ImportMode = ImportKind | 'both';

export type RootStackParamList = {
  Setup: { fromSettings?: boolean } | undefined;
  Home: undefined;
  Settings: undefined;
  Warehouses: undefined;
  Sites: undefined;
  LabelsList: undefined;
  Templates: undefined;
  Import: { kind: ImportMode };
  Operation: { opId: number };
  Signature: {
    opId?: number;
    sigKey?: SignatureKey;
    title: string;
    subtitle?: string;
    defaultSignature?: boolean;
  };
  SignatureLayout: { kind: TemplateKind; customId?: number };
  Result: { opId: number };
  History: undefined;
};
