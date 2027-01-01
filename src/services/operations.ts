import { buildFileName, pad2, roundTo } from '../core/format';
import { documentNumberYear, formatDocumentNumber } from '../core/documentLayout';
import { buildUpdatedStockWorkbook, exportStockFileName } from '../core/exportStock';
import { normalizeText } from '../core/text';
import { archiveFinalizedCopy, removeDoneArchive, removeDraftArchive } from './docArchive';
import { planApply, planRevert, toStockChanges, type PlannedSet } from '../core/stock';
import { isBlankItem, nameFields, normalizedRequesterMode, requesterDisplay, validateForFinalize } from '../core/validation';
import {
  analyzeTemplate,
  defaultHeaderValues,
  fillTemplate,
  parseSignatureBoxes,
  type HeaderValues,
  type LabelBuildContext,
  type LabelItem,
} from '../core/xlsx/labels';
import {
  generateManifest,
  generateRequisition,
  type ManifestData,
  type RequisitionData,
} from '../core/xlsx/templates';
import type { Repo } from '../db/repo';
import type { SqlDb } from '../db/sql';
import type {
  Operation,
  OperationSignatures,
  SignatureKey,
  StockEffect,
  StockEntry,
  TemplateKind,
} from '../core/types';
import {
  DEFAULT_CLERK_SIGNATURE_KEY,
  DEFAULT_CLERK_SIGNATURE_PATH,
  backupStamp,
  docBackupPath,
  generatedPath,
  signaturePath,
  uniqueSuffix,
  type FileStore,
} from './fileStore';

export class ValidationError extends Error {
  readonly errors: string[];
  constructor(errors: string[]) {
    super(errors.join('\n'));
    this.name = 'ValidationError';
    this.errors = errors;
  }
}

const MAX_BACKUPS = 20;

async function applySet(tx: SqlDb, s: PlannedSet): Promise<void> {
  if (s.remove) {
    await tx.run('DELETE FROM stock_item WHERE code = ? AND warehouse_id = ?', [s.code, s.warehouseId]);
    return;
  }
  if (s.existedBefore) {
    await tx.run('UPDATE stock_item SET quantity = ? WHERE code = ? AND warehouse_id = ?', [s.after, s.code, s.warehouseId]);
  } else {
    const desc = s.description ?? s.code;
    await tx.run(
      `INSERT INTO stock_item (code, description, description_norm, quantity, unit, warehouse_id)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(code, warehouse_id) DO UPDATE SET quantity = excluded.quantity`,
      [s.code, desc, normalizeText(desc), s.after, s.unit ?? '', s.warehouseId],
    );
  }
}

export async function backupStock(
  repo: Repo,
  fs: FileStore,
  reason: string,
  operationId: number | null,
  now: Date = new Date(),
  keep: number = MAX_BACKUPS,
): Promise<string> {
  const snapshot = await repo.getStockSnapshot();
  const createdAt = now.toISOString();
  const safeReason = reason.replace(/[^a-zA-Z0-9_]+/g, '_');
  const path = `backups/stock_${backupStamp(now)}_${safeReason}.json`;
  const payload = {
    version: 1,
    createdAt,
    reason,
    operationId,
    warehouses: snapshot.warehouses.map((w) => ({ id: w.id, name: w.name, active: w.active ? 1 : 0 })),
    items: snapshot.items.map((i) => ({
      code: i.code,
      description: i.description,
      quantity: i.quantity,
      unit: i.unit,
      warehouse_id: i.warehouseId,
    })),
  };
  await fs.write(path, JSON.stringify(payload));
  await repo.addBackup({ createdAt, reason, operationId, filePath: path });
  const all = await repo.listBackups();
  for (const old of all.slice(keep)) {
    try {
      await fs.remove(old.filePath);
    } catch {
      // arquivo já ausente
    }
    await repo.deleteBackupRow(old.id);
  }
  return path;
}

export function templateKindFor(op: Pick<Operation, 'type'>): TemplateKind {
  return op.type === 'manifest' ? 'manifest' : 'requisition';
}

async function readPng(fs: FileStore, path: string | null | undefined): Promise<Uint8Array | null> {
  if (!path) return null;
  try {
    if (!(await fs.exists(path))) return null;
    const bytes = await fs.read(path);
    return bytes.length > 0 ? bytes : null;
  } catch {
    return null;
  }
}

async function readSignature(fs: FileStore, signatures: OperationSignatures, key: SignatureKey): Promise<Uint8Array | null> {
  return readPng(fs, signatures[key]);
}

export async function finalizeOperation(repo: Repo, fs: FileStore, opId: number, now: Date = new Date()): Promise<{ operation: Operation; filePath: string; fileName: string; pages: number }> {
  const raw = await repo.getOperation(opId);
  if (!raw) throw new Error('Operação não encontrada.');
  if (raw.status !== 'draft') throw new Error('Só é possível finalizar uma operação em rascunho.');
  // Linhas em branco são só espaço de digitação na tabela: não viram item no documento.
  const cleanItems = (raw.items ?? []).filter((it) => !isBlankItem(it)).map((it, i) => ({ ...it, position: i + 1 }));
  const op: Operation = { ...raw, items: cleanItems };

  let stock: StockEntry[] | undefined;
  if (op.type !== 'manifest') {
    stock = await repo.getStockEntries(op.items.map((i) => i.code));
  }
  const errors = validateForFinalize(op, stock);
  if (errors.length > 0) throw new ValidationError(errors);

  const kind = templateKindFor(op);
  const template = await repo.getTemplate(kind);
  if (!template) throw new Error('Modelo Excel não configurado. Abra Configurações > Modelos Excel.');
  if (!(await fs.exists(template.filePath))) throw new Error('Arquivo do modelo Excel não encontrado. Restaure o modelo nas configurações.');
  const templateBytes = await fs.read(template.filePath);

  const templateModel = (() => {
    try {
      return JSON.parse(template.headerValuesJson || '{}') as HeaderValues;
    } catch {
      return {} as HeaderValues;
    }
  })();
  const defaults = defaultHeaderValues(kind, now);
  const headerValues: HeaderValues = {
    codigo_formulario: templateModel.codigo_formulario || defaults.codigo_formulario,
    revisao: templateModel.revisao || defaults.revisao,
    data_emissao: templateModel.data_emissao || defaults.data_emissao,
  };
  const signatureBoxes = parseSignatureBoxes(template.signatureBoxesJson);

  const numberYear = documentNumberYear(op.operationDate, now);
  const numberSeq = await repo.allocateDocumentNumber(op.type, numberYear);
  const documentNumber = formatDocumentNumber(op.type, numberYear, numberSeq);

  let bytes: Uint8Array;
  let pages: number;
  try {
    const labels = analyzeTemplate(templateBytes);
    const useLabels = labels.recognized.length > 0;
    const warehouses = op.type !== 'manifest' || useLabels ? await repo.listWarehouses(false) : [];
    const whName = new Map(warehouses.map((w) => [w.id, w.name]));
    if (useLabels) {
      let ctx: LabelBuildContext;
      if (op.type === 'manifest') {
        const [deliveredSig, receivedSig] = await Promise.all([
          readSignature(fs, op.signatures, 'clerk'),
          readSignature(fs, op.signatures, 'requester'),
        ]);
        ctx = {
          date: op.operationDate,
          issueDate: now,
          documentNumber,
          originWarehouse: op.originWarehouse.trim(),
          destinationWarehouse: op.destinationWarehouse.trim(),
          requesterName: op.requesterName.trim(),
          requesterMode: 'text',
          requesterText: op.requesterName.trim(),
          requesterSignature: receivedSig,
          signatureBoxes,
          authorizerName: op.authorizerName.trim(),
          clerkName: op.clerkName.trim(),
          clerkSignature: deliveredSig,
          items: op.items.map((it) => ({
            code: it.code,
            description: it.description,
            quantity: roundTo(it.quantity, 3),
            unit: it.unit,
            costCenter: it.costCenter,
            application: it.application,
            unitPrice: roundTo(it.unitPrice ?? 0, 2),
            warehouseName: it.warehouseId !== null ? whName.get(it.warehouseId) ?? '' : '',
          })),
          headerValues,
        };
      } else {
        const mode = normalizedRequesterMode(op);
        const reqSig = mode === 'signature' ? await readPng(fs, op.requesterSignature || op.signatures?.requester) : null;
        const [authSig, clerkSig] = await Promise.all([
          readSignature(fs, op.signatures, 'authorizer'),
          readSignature(fs, op.signatures, 'clerk'),
        ]);
        ctx = {
          date: op.operationDate,
          issueDate: now,
          documentNumber,
          originWarehouse: op.originWarehouse.trim(),
          destinationWarehouse: op.destinationWarehouse.trim(),
          requesterName: op.requesterName.trim(),
          requesterMode: mode,
          requesterText: requesterDisplay(op),
          requesterSignature: reqSig,
          signatureBoxes,
          authorizerName: op.authorizerName.trim(),
          authorizerSignature: authSig,
          clerkName: op.clerkName.trim(),
          clerkSignature: clerkSig,
          items: op.items.map((it) => ({
            code: it.code,
            description: it.description,
            quantity: roundTo(it.quantity, 3),
            unit: it.unit,
            costCenter: it.costCenter,
            application:
              it.application.trim() ||
              (op.type === 'transfer' && op.destinationWarehouse.trim()
                ? `Dep. destino: ${op.destinationWarehouse.trim()}`
                : ''),
            unitPrice: it.unitPrice,
            warehouseName: it.warehouseId !== null ? whName.get(it.warehouseId) ?? '' : '',
          })),
          headerValues,
        };
      }
      bytes = fillTemplate(templateBytes, ctx);
      pages = 1;
    } else if (op.type === 'manifest') {
      const [deliveredSig, receivedSig] = await Promise.all([
        readSignature(fs, op.signatures, 'clerk'),
        readSignature(fs, op.signatures, 'requester'),
      ]);
      const data: ManifestData = {
        issueWarehouse: op.originWarehouse.trim(),
        destinationWarehouse: op.destinationWarehouse.trim(),
        date: op.operationDate,
        pickupDate: op.operationDate,
        deliveredBy: op.clerkName.trim(),
        receivedBy: op.requesterName.trim(),
        deliveredBySignature: deliveredSig,
        receivedBySignature: receivedSig,
        items: op.items.map((it) => ({
          description: it.description,
          quantity: roundTo(it.quantity, 3),
          unit: it.unit,
          unitPrice: roundTo(it.unitPrice ?? 0, 2),
        })),
      };
      const doc = generateManifest(templateBytes, data);
      bytes = doc.bytes;
      pages = doc.pages;
    } else {
      const mode = normalizedRequesterMode(op);
      const reqSig =
        mode === 'signature'
          ? await readPng(fs, op.requesterSignature || op.signatures?.requester)
          : null;
      const [authSig, clerkSig] = await Promise.all([
        readSignature(fs, op.signatures, 'authorizer'),
        readSignature(fs, op.signatures, 'clerk'),
      ]);
      const data: RequisitionData = {
        date: op.operationDate,
        issueDate: now,
        requester: requesterDisplay(op),
        requesterMode: mode,
        authorizer: op.authorizerName.trim(),
        clerk: op.clerkName.trim(),
        requesterSignature: reqSig,
        authorizerSignature: authSig,
        clerkSignature: clerkSig,
        items: op.items.map((it) => ({
          quantity: roundTo(it.quantity, 3),
          unit: it.unit,
          code: it.code,
          description: it.description,
          costCenter: it.costCenter,
          application:
            it.application.trim() ||
            (op.type === 'transfer' && op.destinationWarehouse.trim()
              ? `Dep. destino: ${op.destinationWarehouse.trim()}`
              : ''),
        })),
      };
      const doc = generateRequisition(templateBytes, data);
      bytes = doc.bytes;
      pages = doc.pages;
    }
  } catch (err) {
    const detail = err instanceof Error ? err.stack || err.message : String(err);
    const stamp = now.toISOString().replace(/[:.]/g, '-');
    const logPath = `backups/logs/generation_error_${stamp}_op${opId}.log`;
    try {
      await fs.write(logPath, `Operação ${opId}\nData: ${now.toISOString()}\nModelo: ${template.filePath}\n\n${detail}\n`);
    } catch {
      // não impedir a mensagem amigável se o log falhar
    }
    const error = new Error('Não foi possível gerar o arquivo. O rascunho foi mantido. Detalhes técnicos foram salvos para conferência.');
    (error as Error & { cause?: unknown }).cause = err;
    throw error;
  }

  const baseName = buildFileName(op.type, now);
  let fileName = baseName;
  let attempt = 1;
  while (await fs.exists(generatedPath(fileName))) {
    attempt++;
    fileName = uniqueSuffix(baseName, attempt);
  }
  const filePath = generatedPath(fileName);
  await fs.write(filePath, bytes);
  await fs.write(docBackupPath(fileName), bytes);

  const timestamp = now.toISOString();
  await repo.updateOperationFields(opId, {
    status: 'finalized',
    documentNumber,
    generatedFilePath: filePath,
    headerSnapshotJson: JSON.stringify({ ...headerValues, generatedAt: timestamp }),
    finalizedAt: timestamp,
    updatedAt: timestamp,
  });
  if (cleanItems.length !== (raw.items ?? []).length) {
    await repo.saveDraft(op);
  }
  const updated = (await repo.getOperation(opId))!;
  await archiveFinalizedCopy(fs, updated, filePath);
  return { operation: updated, filePath, fileName, pages };
}

export async function confirmSentPrinted(repo: Repo, fs: FileStore, opId: number, now: Date = new Date()): Promise<Operation> {
  const op = await repo.getOperation(opId);
  if (!op) throw new Error('Operação não encontrada.');
  if (op.status !== 'finalized') throw new Error('Só é possível confirmar uma operação finalizada.');
  const timestamp = now.toISOString();
  if (op.stockApplied) {
    await repo.updateOperationFields(opId, { status: 'sent_printed', sentAt: timestamp, updatedAt: timestamp });
    return (await repo.getOperation(opId))!;
  }
  if (op.type === 'manifest') {
    await repo.updateOperationFields(opId, {
      status: 'sent_printed',
      stockApplied: true,
      sentAt: timestamp,
      updatedAt: timestamp,
    });
    return (await repo.getOperation(opId))!;
  }
  const stock = await repo.getStockEntries(op.items.map((i) => i.code));
  const warehouses = await repo.listWarehouses(false);
  const plan = planApply(op, stock, warehouses);
  if (plan.errors.length > 0) throw new ValidationError(plan.errors);
  if (plan.sets.length > 0) {
    await backupStock(repo, fs, `apply_${op.type}`, opId, now);
  }
  const names = new Map<number, string>(warehouses.map((w) => [w.id, w.name]));
  const changes = toStockChanges(plan.sets, names);
  const effect: StockEffect = { appliedAt: timestamp, changes };
  await repo.db.transaction(async (tx) => {
    for (const s of plan.sets) await applySet(tx, s);
    await tx.run(
      'UPDATE operation SET status = ?, stock_applied = 1, stock_effect_json = ?, sent_at = ?, updated_at = ? WHERE id = ?',
      ['sent_printed', JSON.stringify(effect), timestamp, timestamp, opId],
    );
  });
  return (await repo.getOperation(opId))!;
}

export async function cancelOperation(
  repo: Repo,
  fs: FileStore,
  opId: number,
  revertStock: boolean,
  now: Date = new Date(),
): Promise<{ operation: Operation; warnings: string[] }> {
  const op = await repo.getOperation(opId);
  if (!op) throw new Error('Operação não encontrada.');
  if (op.status === 'cancelled') throw new Error('Esta operação já foi cancelada.');
  const timestamp = now.toISOString();
  const warnings: string[] = [];

  if (op.stockApplied && revertStock && op.type !== 'manifest') {
    const codes = op.items.map((i) => i.code).concat((op.stockEffect?.changes ?? []).map((c) => c.code));
    const stock = await repo.getStockEntries(codes);
    const warehouses = await repo.listWarehouses(false);
    const plan = planRevert(op, stock, warehouses);
    if (plan.errors.length > 0) throw new ValidationError(plan.errors);
    warnings.push(...plan.warnings);
    if (plan.sets.length > 0) {
      await backupStock(repo, fs, 'revert_operation', opId, now);
    }
    const effect: StockEffect = { ...(op.stockEffect as StockEffect), revertedAt: timestamp };
    await repo.db.transaction(async (tx) => {
      for (const s of plan.sets) await applySet(tx, s);
      await tx.run(
        'UPDATE operation SET status = ?, stock_applied = 0, stock_effect_json = ?, updated_at = ? WHERE id = ?',
        ['cancelled', JSON.stringify(effect), timestamp, opId],
      );
    });
  } else {
    await repo.updateOperationFields(opId, { status: 'cancelled', updatedAt: timestamp });
  }
  const cancelled = (await repo.getOperation(opId))!;
  await removeDraftArchive(fs, cancelled);
  await removeDoneArchive(fs, cancelled);
  return { operation: cancelled, warnings };
}

export async function saveOperationSignature(
  repo: Repo,
  fs: FileStore,
  opId: number,
  key: SignatureKey,
  png: Uint8Array,
): Promise<string> {
  const op = await repo.getOperation(opId);
  if (!op) throw new Error('Operação não encontrada.');
  const path = signaturePath(opId, key);
  await fs.write(path, png);
  const signatures: OperationSignatures = { ...op.signatures, [key]: path };
  const patch: Parameters<typeof repo.updateOperationFields>[1] = {
    signatures,
    updatedAt: new Date().toISOString(),
  };
  if (key === 'requester' && op.type !== 'manifest') {
    const wasSite = op.requesterMode === 'site' || op.requesterMode === 'cost_center';
    const typedName = wasSite ? '' : (op.requesterName || op.requesterText || '').trim();
    patch.requesterMode = 'signature';
    patch.requesterSignature = path;
    patch.requesterName = typedName;
    patch.requesterText = '';
  }
  await repo.updateOperationFields(opId, patch);
  return path;
}

export async function removeOperationSignature(repo: Repo, fs: FileStore, opId: number, key: SignatureKey): Promise<void> {
  const op = await repo.getOperation(opId);
  if (!op) throw new Error('Operação não encontrada.');
  const path = key === 'requester' && op.type !== 'manifest' ? op.requesterSignature || op.signatures[key] : op.signatures[key];
  const signatures: OperationSignatures = { ...op.signatures };
  delete signatures[key];
  const patch: Parameters<typeof repo.updateOperationFields>[1] = {
    signatures,
    updatedAt: new Date().toISOString(),
  };
  if (key === 'requester' && op.type !== 'manifest') patch.requesterSignature = null;
  await repo.updateOperationFields(opId, patch);
  if (path && path !== DEFAULT_CLERK_SIGNATURE_PATH) {
    try {
      await fs.remove(path);
    } catch {
      // ignore
    }
  }
}

/** Grava a assinatura padrão do almoxarife para uso em qualquer operação do dispositivo. */
export async function saveDefaultClerkSignature(repo: Repo, fs: FileStore, png: Uint8Array): Promise<string> {
  if (!png || png.length === 0) throw new Error('A assinatura saiu vazia. Tente novamente.');
  await fs.write(DEFAULT_CLERK_SIGNATURE_PATH, png);
  await repo.setSetting(DEFAULT_CLERK_SIGNATURE_KEY, DEFAULT_CLERK_SIGNATURE_PATH);
  return DEFAULT_CLERK_SIGNATURE_PATH;
}

export async function clearDefaultClerkSignature(repo: Repo, fs: FileStore): Promise<void> {
  await repo.setSetting(DEFAULT_CLERK_SIGNATURE_KEY, '');
  try {
    const ref = await repo.db.get<{ n: number }>(
      'SELECT COUNT(*) AS n FROM operation WHERE signatures LIKE ? OR requester_signature = ?',
      [`%${DEFAULT_CLERK_SIGNATURE_PATH}%`, DEFAULT_CLERK_SIGNATURE_PATH],
    );
    if ((ref?.n ?? 0) === 0 && (await fs.exists(DEFAULT_CLERK_SIGNATURE_PATH))) await fs.remove(DEFAULT_CLERK_SIGNATURE_PATH);
  } catch {
    // arquivo já ausente ou em uso por outra operação
  }
}

export function describeOperation(op: Operation): string {
  if (op.type === 'manifest') {
    return `${op.originWarehouse || '—'} → ${op.destinationWarehouse || '—'}`;
  }
  const allOrigins = (op.originScope ?? 'all') === 'all' || !op.originWarehouse.trim();
  const originLabel = allOrigins ? 'Todos os depósitos' : op.originWarehouse;
  if (op.type === 'transfer') {
    return `${originLabel} → ${op.destinationWarehouse || 'Centro de custo / obra'}`;
  }
  return originLabel;
}

export function signerFields(op: Pick<Operation, 'type'>) {
  return nameFields(op.type);
}

export function backupCountLimit(): number {
  return MAX_BACKUPS;
}

export function timeLabel(date: Date): string {
  return `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

export async function createOperationWithDefaults(
  repo: Repo,
  type: Operation['type'],
  dateIso: string,
  fs?: FileStore,
): Promise<number> {
  const id = await repo.createOperation(type, dateIso);
  try {
    const [userName, scopeRaw, defaultSig] = await Promise.all([
      repo.getSetting('user_name'),
      repo.getSetting('default_origin_scope'),
      repo.getSetting(DEFAULT_CLERK_SIGNATURE_KEY),
    ]);
    const patch: Parameters<Repo['updateOperationFields']>[1] = {};
    if (userName && userName.trim()) patch.clerkName = userName.trim();
    const sigPath = (defaultSig ?? '').trim();
    if (sigPath && sigPath === DEFAULT_CLERK_SIGNATURE_PATH && (!fs || (await fs.exists(sigPath)))) {
      patch.signatures = { ...(patch.signatures ?? {}), clerk: sigPath };
    }
    if (type !== 'manifest') {
      const scope = (scopeRaw ?? 'all').trim();
      if (scope && scope !== 'all') {
        const warehouses = await repo.listWarehouses(true, false);
        const w = warehouses.find((x) => String(x.id) === scope || normalizeText(x.name) === normalizeText(scope));
        if (w) {
          patch.originScope = String(w.id);
          patch.originWarehouse = w.name;
        } else {
          patch.originScope = 'all';
          patch.originWarehouse = '';
        }
      } else {
        patch.originScope = 'all';
        patch.originWarehouse = '';
      }
    }
    if (Object.keys(patch).length > 0) await repo.updateOperationFields(id, patch);
  } catch {
    // sem padrões: rascunho fica como está
  }
  return id;
}

export async function deleteDraftOperation(repo: Repo, fs: FileStore, opId: number): Promise<void> {
  const op = await repo.getOperation(opId);
  if (!op) throw new Error('Operação não encontrada.');
  if (op.status !== 'draft') throw new Error('Só é possível excluir operações em rascunho.');
  const paths = new Set<string>();
  for (const p of Object.values(op.signatures ?? {})) if (p) paths.add(p);
  if (op.requesterSignature) paths.add(op.requesterSignature);
  if (op.generatedFilePath) paths.add(op.generatedFilePath);
  const deleted = await repo.deleteDraftOperation(opId);
  if (!deleted) throw new Error('Não foi possível excluir o rascunho.');
  for (const p of paths) {
    if (p === DEFAULT_CLERK_SIGNATURE_PATH) continue;
    try {
      await fs.remove(p);
    } catch {
      // arquivo já ausente
    }
  }
  await removeDraftArchive(fs, op);
}

export async function generateStockExport(
  repo: Repo,
  fs: FileStore,
  now: Date = new Date(),
): Promise<{ filePath: string; fileName: string; bytes: Uint8Array }> {
  const last = await repo.lastImport('stock');
  if (!last) throw new Error('Importe o estoque antes de baixar o estoque atualizado.');
  if (!last.originalFilePath || !(await fs.exists(last.originalFilePath))) {
    throw new Error('O arquivo original desta importação não está disponível. Reimporte a planilha de estoque para poder baixar o estoque atualizado.');
  }
  const mapping = JSON.parse(last.columnMappingJson) as Parameters<typeof buildUpdatedStockWorkbook>[1];
  const original = await fs.read(last.originalFilePath);
  const rows = await repo.exportStockRows();
  const bytes = buildUpdatedStockWorkbook(original, mapping, rows);
  const fileName = exportStockFileName(now);
  const filePath = `backups/estoque/${fileName}`;
  await fs.write(filePath, bytes);
  return { filePath, fileName, bytes };
}
