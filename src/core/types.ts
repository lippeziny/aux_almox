export type OperationType = 'withdrawal' | 'transfer' | 'manifest';
export type OperationStatus = 'draft' | 'finalized' | 'sent_printed' | 'cancelled';
export type ItemSource = 'stock' | 'sap' | 'manual';
export type SignatureKey = 'requester' | 'authorizer' | 'clerk';
export type SignatureTag = 'solicitante' | 'autorizador' | 'almoxarife' | 'entregue_por' | 'retirador';
export interface SignatureBox {
  xPct: number;
  yPct: number;
  wPct: number;
  hPct: number;
}
export type SignatureBoxes = Partial<Record<SignatureTag, SignatureBox>>;
export type ImportKind = 'stock' | 'sap';
export type TemplateKind = 'requisition' | 'manifest';
export type RequesterMode = 'signature' | 'site' | 'text' | 'cost_center';

export interface Warehouse {
  id: number;
  name: string;
  /** Apelido curto escolhido na configuração; vazio quando não definido. */
  nickname: string;
  active: boolean;
  managed: boolean;
  siteId: number | null;
  source: 'imported' | 'manual';
}

export interface Site {
  id: number;
  name: string;
}

export interface CostCenter {
  id: number;
  name: string;
  code: string;
  description: string;
  siteId: number | null;
  siteName?: string;
}

export interface StockItem {
  id: number;
  code: string;
  description: string;
  descriptionNorm: string;
  quantity: number;
  unit: string;
  warehouseId: number;
  warehouseName: string;
}

export interface StockEntry {
  code: string;
  description: string;
  quantity: number;
  unit: string;
  warehouseId: number;
  sourceSheet?: string;
  sourceRow?: number | null;
}

export interface SapItem {
  code: string;
  description: string;
  descriptionNorm: string;
  unitPrice: number | null;
  unit: string;
}

export interface ImportLog {
  id: number;
  kind: ImportKind;
  fileName: string;
  importedAt: string;
  columnMappingJson: string;
  rowCount: number;
  originalFilePath?: string | null;
}

export interface ImportMapping {
  sheetName: string;
  headerRow: number;
  code: number;
  description: number;
  quantity?: number | null;
  warehouse?: number | null;
  unit?: number;
  price?: number;
  description2?: number;
}

export interface OperationItem {
  id?: number;
  position: number;
  code: string;
  description: string;
  quantity: number;
  unit: string;
  costCenter: string;
  application: string;
  unitPrice: number | null;
  source: ItemSource;
  warehouseId: number | null;
}

export interface OperationSignatures {
  requester?: string;
  authorizer?: string;
  clerk?: string;
}

export interface StockEffect {
  appliedAt: string;
  changes: StockChange[];
  revertedAt?: string;
}

export interface StockChange {
  code: string;
  warehouseId: number;
  warehouseName: string;
  before: number;
  after: number;
  existedBefore?: boolean;
}

export interface Operation {
  id: number;
  type: OperationType;
  status: OperationStatus;
  operationDate: string;
  originWarehouse: string;
  originScope?: string | null;
  destinationWarehouse: string;
  requesterName: string;
  authorizerName: string;
  clerkName: string;
  requesterMode?: RequesterMode | '';
  requesterText?: string;
  requesterSignature?: string | null;
  signatures: OperationSignatures;
  headerSnapshotJson?: string | null;
  documentNumber?: string | null;
  generatedFilePath: string | null;
  stockApplied: boolean;
  stockEffect: StockEffect | null;
  createdAt: string;
  updatedAt: string;
  finalizedAt: string | null;
  sentAt: string | null;
  items: OperationItem[];
  itemCount?: number;
}

export interface StockBackup {
  id: number;
  createdAt: string;
  reason: string;
  operationId: number | null;
  filePath: string;
}

export interface DocTemplate {
  id: number;
  kind: TemplateKind;
  filePath: string;
  cellMappingJson: string;
  headerValuesJson?: string;
  signatureBoxesJson?: string;
}

export interface CustomTemplate {
  id: number;
  kind: TemplateKind;
  name: string;
  filePath: string;
  tagsJson: string;
  headerValuesJson?: string;
  signatureBoxesJson?: string;
  createdAt: string;
}

export interface SignatureSlot {
  tag: SignatureTag;
  sheet: string;
  cell: string;
  mergeRef: string;
  cols: number;
  rows: number;
  nativeWidth: number;
  nativeHeight: number;
}

export interface TemplateLabels {
  recognized: string[];
  unknown: { tag: string; suggestion: string | null }[];
  itemTags: string[];
  hasItemTags: boolean;
  signatureWarnings: string[];
  headerTags: string[];
  signatureSlots: SignatureSlot[];
}

export interface SearchResult {
  code: string;
  description: string;
  unit: string;
  quantity: number | null;
  unitPrice: number | null;
  warehouseId: number | null;
  warehouseName: string;
  source: 'stock' | 'sap';
}
