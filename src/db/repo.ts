import type { SqlDb, SqlParam } from './sql';
import type {
  DocTemplate,
  ImportKind,
  ImportLog,
  ImportMapping,
  ItemSource,
  Operation,
  OperationItem,
  OperationSignatures,
  OperationStatus,
  OperationType,
  SapItem,
  SearchResult,
  StockBackup,
  StockEffect,
  StockEntry,
  TemplateKind,
  Warehouse,
} from '../core/types';
import { escapeLike, normalizeText, tokenize } from '../core/text';
import { nowIso } from '../core/format';

export interface StockImportRow {
  code: string;
  description: string;
  quantity: number;
  unit: string;
  warehouseName: string;
}

export interface SapImportRow {
  code: string;
  description: string;
  unitPrice: number | null;
  unit: string;
}

export interface OperationPatch {
  status?: OperationStatus;
  operationDate?: string;
  originWarehouse?: string;
  destinationWarehouse?: string;
  requesterName?: string;
  authorizerName?: string;
  clerkName?: string;
  signatures?: OperationSignatures;
  generatedFilePath?: string | null;
  stockApplied?: boolean;
  stockEffect?: StockEffect | null;
  finalizedAt?: string | null;
  sentAt?: string | null;
  updatedAt?: string;
}

export interface OperationFilter {
  type?: OperationType;
  status?: OperationStatus;
  pendingOnly?: boolean;
  dateFrom?: string;
  dateTo?: string;
  limit?: number;
}

interface OperationRow {
  id: number;
  type: OperationType;
  status: OperationStatus;
  operation_date: string;
  origin_warehouse: string;
  destination_warehouse: string;
  requester_name: string;
  authorizer_name: string;
  clerk_name: string;
  signatures: string;
  generated_file_path: string | null;
  stock_applied: number;
  stock_effect_json: string | null;
  created_at: string;
  updated_at: string;
  finalized_at: string | null;
  sent_at: string | null;
  item_count?: number;
}

interface OperationItemRow {
  id: number;
  operation_id: number;
  position: number;
  code: string;
  description: string;
  quantity: number;
  unit: string;
  cost_center: string;
  application: string;
  unit_price: number | null;
  source: ItemSource;
  warehouse_id: number | null;
}

function parseJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function mapOperation(row: OperationRow, items: OperationItem[]): Operation {
  return {
    id: row.id,
    type: row.type,
    status: row.status,
    operationDate: row.operation_date,
    originWarehouse: row.origin_warehouse ?? '',
    destinationWarehouse: row.destination_warehouse ?? '',
    requesterName: row.requester_name ?? '',
    authorizerName: row.authorizer_name ?? '',
    clerkName: row.clerk_name ?? '',
    signatures: parseJson<OperationSignatures>(row.signatures, {}),
    generatedFilePath: row.generated_file_path,
    stockApplied: !!row.stock_applied,
    stockEffect: parseJson<StockEffect | null>(row.stock_effect_json, null),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    finalizedAt: row.finalized_at,
    sentAt: row.sent_at,
    items,
    itemCount: row.item_count ?? items.length,
  };
}

function mapOperationItem(row: OperationItemRow): OperationItem {
  return {
    id: row.id,
    position: row.position,
    code: row.code ?? '',
    description: row.description ?? '',
    quantity: Number(row.quantity) || 0,
    unit: row.unit ?? '',
    costCenter: row.cost_center ?? '',
    application: row.application ?? '',
    unitPrice: row.unit_price === null || row.unit_price === undefined ? null : Number(row.unit_price),
    source: row.source,
    warehouseId: row.warehouse_id === null || row.warehouse_id === undefined ? null : Number(row.warehouse_id),
  };
}

function mapWarehouse(row: { id: number; name: string; active: number }): Warehouse {
  return { id: row.id, name: row.name, active: !!row.active };
}

const OP_SELECT = `SELECT o.*, (SELECT COUNT(*) FROM operation_item oi WHERE oi.operation_id = o.id) AS item_count FROM operation o`;

export class Repo {
  constructor(readonly db: SqlDb) {}

  async getSetting(key: string): Promise<string | null> {
    const row = await this.db.get<{ value: string }>('SELECT value FROM setting WHERE key = ?', [key]);
    return row ? row.value : null;
  }

  async setSetting(key: string, value: string): Promise<void> {
    await this.db.run('INSERT INTO setting (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', [key, value]);
  }

  async listWarehouses(activeOnly = false): Promise<Warehouse[]> {
    const sql = activeOnly
      ? 'SELECT id, name, active FROM warehouse WHERE active = 1 ORDER BY name COLLATE NOCASE'
      : 'SELECT id, name, active FROM warehouse ORDER BY active DESC, name COLLATE NOCASE';
    const rows = await this.db.all<{ id: number; name: string; active: number }>(sql);
    return rows.map(mapWarehouse);
  }

  async getWarehouse(id: number): Promise<Warehouse | null> {
    const row = await this.db.get<{ id: number; name: string; active: number }>('SELECT id, name, active FROM warehouse WHERE id = ?', [id]);
    return row ? mapWarehouse(row) : null;
  }

  async findWarehouseByName(name: string): Promise<Warehouse | null> {
    const clean = (name ?? '').trim();
    if (!clean) return null;
    const row = await this.db.get<{ id: number; name: string; active: number }>(
      'SELECT id, name, active FROM warehouse WHERE name = ? COLLATE NOCASE',
      [clean],
    );
    return row ? mapWarehouse(row) : null;
  }

  async renameWarehouse(id: number, name: string): Promise<void> {
    const clean = name.trim();
    if (!clean) throw new Error('Informe o nome do depósito');
    const dup = await this.db.get<{ id: number }>('SELECT id FROM warehouse WHERE name = ? COLLATE NOCASE AND id <> ?', [clean, id]);
    if (dup) throw new Error('Já existe um depósito com esse nome');
    const old = await this.db.get<{ name: string }>('SELECT name FROM warehouse WHERE id = ?', [id]);
    if (!old) throw new Error('Depósito não encontrado');
    await this.db.transaction(async (tx) => {
      await tx.run('UPDATE warehouse SET name = ? WHERE id = ?', [clean, id]);
      await tx.run(
        `UPDATE operation SET origin_warehouse = ?
         WHERE status = 'draft' AND origin_warehouse = ? COLLATE NOCASE`,
        [clean, old.name],
      );
      await tx.run(
        `UPDATE operation SET destination_warehouse = ?
         WHERE status = 'draft' AND destination_warehouse = ? COLLATE NOCASE`,
        [clean, old.name],
      );
    });
  }

  async setWarehouseActive(id: number, active: boolean): Promise<void> {
    await this.db.run('UPDATE warehouse SET active = ? WHERE id = ?', [active ? 1 : 0, id]);
  }

  async countStockItems(): Promise<number> {
    const row = await this.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM stock_item');
    return row?.n ?? 0;
  }

  async countSapItems(): Promise<number> {
    const row = await this.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM sap_item');
    return row?.n ?? 0;
  }

  async lastImport(kind: ImportKind): Promise<ImportLog | null> {
    const row = await this.db.get<{
      id: number;
      kind: ImportKind;
      file_name: string;
      imported_at: string;
      column_mapping_json: string;
      row_count: number;
    }>('SELECT * FROM import_log WHERE kind = ? ORDER BY id DESC LIMIT 1', [kind]);
    if (!row) return null;
    return {
      id: row.id,
      kind: row.kind,
      fileName: row.file_name,
      importedAt: row.imported_at,
      columnMappingJson: row.column_mapping_json,
      rowCount: row.row_count,
    };
  }

  async getStockEntries(codes?: string[]): Promise<StockEntry[]> {
    let rows: { code: string; description: string; quantity: number; unit: string; warehouse_id: number }[];
    if (codes && codes.length > 0) {
      const unique = Array.from(new Set(codes));
      const placeholders = unique.map(() => '?').join(',');
      rows = await this.db.all(
        `SELECT code, description, quantity, unit, warehouse_id FROM stock_item WHERE code IN (${placeholders})`,
        unique,
      );
    } else {
      rows = await this.db.all('SELECT code, description, quantity, unit, warehouse_id FROM stock_item');
    }
    return rows.map((r) => ({
      code: r.code,
      description: r.description,
      quantity: Number(r.quantity) || 0,
      unit: r.unit ?? '',
      warehouseId: r.warehouse_id,
    }));
  }

  async getStockSnapshot(): Promise<{ warehouses: Warehouse[]; items: StockEntry[] }> {
    const warehouses = await this.listWarehouses(false);
    const items = await this.getStockEntries();
    return { warehouses, items };
  }

  async replaceStock(rows: StockImportRow[], meta: { fileName: string; mappingJson: string }): Promise<{ imported: number; warehouses: number }> {
    return this.db.transaction(async (tx) => {
      await tx.run('DELETE FROM stock_item');
      const existing = await tx.all<{ id: number; name: string }>('SELECT id, name FROM warehouse');
      const whMap = new Map<string, number>();
      for (const w of existing) whMap.set(w.name.toLowerCase(), w.id);
      const touched = new Set<string>();
      const prepared: { code: string; description: string; norm: string; quantity: number; unit: string; wid: number }[] = [];
      for (const r of rows) {
        const whName = r.warehouseName.trim();
        const key = whName.toLowerCase();
        let wid = whMap.get(key);
        if (wid === undefined) {
          const res = await tx.run('INSERT INTO warehouse (name, active) VALUES (?, 1)', [whName]);
          wid = res.lastInsertRowId;
          whMap.set(key, wid);
        }
        touched.add(key);
        prepared.push({
          code: r.code,
          description: r.description,
          norm: normalizeText(r.description),
          quantity: r.quantity,
          unit: r.unit ?? '',
          wid,
        });
      }
      const CHUNK = 50;
      for (let i = 0; i < prepared.length; i += CHUNK) {
        const chunk = prepared.slice(i, i + CHUNK);
        const placeholders = chunk.map(() => '(?, ?, ?, ?, ?, ?)').join(', ');
        const params: SqlParam[] = [];
        for (const r of chunk) params.push(r.code, r.description, r.norm, r.quantity, r.unit, r.wid);
        await tx.run(
          `INSERT INTO stock_item (code, description, description_norm, quantity, unit, warehouse_id)
           VALUES ${placeholders}
           ON CONFLICT(code, warehouse_id) DO UPDATE SET
             description = excluded.description,
             description_norm = excluded.description_norm,
             quantity = excluded.quantity,
             unit = excluded.unit`,
          params,
        );
      }
      await tx.run(
        'INSERT INTO import_log (kind, file_name, imported_at, column_mapping_json, row_count) VALUES (?, ?, ?, ?, ?)',
        ['stock', meta.fileName, nowIso(), meta.mappingJson, prepared.length],
      );
      return { imported: prepared.length, warehouses: touched.size };
    });
  }

  async replaceSap(rows: SapImportRow[], meta: { fileName: string; mappingJson: string }): Promise<{ imported: number }> {
    return this.db.transaction(async (tx) => {
      await tx.run('DELETE FROM sap_item');
      const CHUNK = 80;
      for (let i = 0; i < rows.length; i += CHUNK) {
        const chunk = rows.slice(i, i + CHUNK);
        const placeholders = chunk.map(() => '(?, ?, ?, ?, ?)').join(', ');
        const params: SqlParam[] = [];
        for (const r of chunk) params.push(r.code, r.description, normalizeText(r.description), r.unitPrice, r.unit ?? '');
        await tx.run(
          `INSERT INTO sap_item (code, description, description_norm, unit_price, unit)
           VALUES ${placeholders}
           ON CONFLICT(code) DO UPDATE SET
             description = excluded.description,
             description_norm = excluded.description_norm,
             unit_price = excluded.unit_price,
             unit = excluded.unit`,
          params,
        );
      }
      await tx.run(
        'INSERT INTO import_log (kind, file_name, imported_at, column_mapping_json, row_count) VALUES (?, ?, ?, ?, ?)',
        ['sap', meta.fileName, nowIso(), meta.mappingJson, rows.length],
      );
      return { imported: rows.length };
    });
  }

  async searchStock(query: string, opts: { warehouseId?: number | null; limit?: number } = {}): Promise<SearchResult[]> {
    const q = (query ?? '').trim();
    const tokens = tokenize(q);
    if (!q) return [];
    const limit = opts.limit ?? 30;
    const params: SqlParam[] = [];
    let where = '';
    if (opts.warehouseId) {
      where = ' AND si.warehouse_id = ?';
      params.push(opts.warehouseId);
    }
    const prefix = `${escapeLike(q)}%`;
    const contains = `%${escapeLike(q)}%`;
    params.push(prefix, contains);
    const descConds = tokens.map(() => `si.description_norm LIKE ? ESCAPE '\\'`).join(' AND ');
    params.push(...tokens.map((t) => `%${escapeLike(t)}%`));
    params.push(q, prefix, contains, limit);
    const sql = `
      SELECT si.code AS code, si.description AS description, si.unit AS unit, si.quantity AS quantity,
             NULL AS unitPrice, si.warehouse_id AS warehouseId, w.name AS warehouseName, 'stock' AS source
      FROM stock_item si JOIN warehouse w ON w.id = si.warehouse_id
      WHERE w.active = 1${where}
        AND ((si.code LIKE ? ESCAPE '\\' OR si.code LIKE ? ESCAPE '\\') OR (${descConds}))
      ORDER BY CASE WHEN si.code = ? THEN 0 WHEN si.code LIKE ? ESCAPE '\\' THEN 1 WHEN si.code LIKE ? ESCAPE '\\' THEN 2 ELSE 3 END,
               si.code COLLATE NOCASE, w.name COLLATE NOCASE
      LIMIT ?`;
    return this.db.all<SearchResult>(sql, params);
  }

  async searchSap(query: string, limit = 30): Promise<SearchResult[]> {
    const q = (query ?? '').trim();
    const tokens = tokenize(q);
    if (!q) return [];
    const prefix = `${escapeLike(q)}%`;
    const contains = `%${escapeLike(q)}%`;
    const params: SqlParam[] = [prefix, contains];
    const descConds = tokens.map(() => `description_norm LIKE ? ESCAPE '\\'`).join(' AND ');
    params.push(...tokens.map((t) => `%${escapeLike(t)}%`));
    params.push(q, prefix, contains, limit);
    const sql = `
      SELECT code AS code, description AS description, unit AS unit, NULL AS quantity,
             unit_price AS unitPrice, NULL AS warehouseId, '' AS warehouseName, 'sap' AS source
      FROM sap_item
      WHERE (code LIKE ? ESCAPE '\\' OR code LIKE ? ESCAPE '\\') OR (${descConds})
      ORDER BY CASE WHEN code = ? THEN 0 WHEN code LIKE ? ESCAPE '\\' THEN 1 WHEN code LIKE ? ESCAPE '\\' THEN 2 ELSE 3 END,
               code COLLATE NOCASE
      LIMIT ?`;
    return this.db.all<SearchResult>(sql, params);
  }

  async getSapItem(code: string): Promise<SapItem | null> {
    const clean = (code ?? '').trim();
    if (!clean) return null;
    const row = await this.db.get<{ code: string; description: string; description_norm: string; unit_price: number | null; unit: string }>(
      'SELECT code, description, description_norm, unit_price, unit FROM sap_item WHERE code = ? OR code = ? COLLATE NOCASE LIMIT 1',
      [clean, clean],
    );
    if (!row) return null;
    return {
      code: row.code,
      description: row.description,
      descriptionNorm: row.description_norm,
      unitPrice: row.unit_price === null || row.unit_price === undefined ? null : Number(row.unit_price),
      unit: row.unit ?? '',
    };
  }

  async createOperation(type: OperationType, dateIso: string): Promise<number> {
    const now = nowIso();
    const res = await this.db.run(
      `INSERT INTO operation (type, status, operation_date, created_at, updated_at) VALUES (?, 'draft', ?, ?, ?)`,
      [type, dateIso, now, now],
    );
    return res.lastInsertRowId;
  }

  async getOperation(id: number): Promise<Operation | null> {
    const row = await this.db.get<OperationRow>(`${OP_SELECT} WHERE o.id = ?`, [id]);
    if (!row) return null;
    const itemRows = await this.db.all<OperationItemRow>('SELECT * FROM operation_item WHERE operation_id = ? ORDER BY position, id', [id]);
    const items = itemRows.map(mapOperationItem);
    return mapOperation(row, items);
  }

  async listOperations(filter: OperationFilter = {}): Promise<Operation[]> {
    const conds: string[] = [];
    const params: SqlParam[] = [];
    if (filter.type) {
      conds.push('o.type = ?');
      params.push(filter.type);
    }
    if (filter.status) {
      conds.push('o.status = ?');
      params.push(filter.status);
    }
    if (filter.pendingOnly) {
      conds.push(`o.status IN ('draft', 'finalized')`);
    }
    if (filter.dateFrom) {
      conds.push('o.operation_date >= ?');
      params.push(filter.dateFrom);
    }
    if (filter.dateTo) {
      conds.push('o.operation_date <= ?');
      params.push(filter.dateTo);
    }
    const where = conds.length ? ` WHERE ${conds.join(' AND ')}` : '';
    const limit = filter.limit ? ` LIMIT ${Math.max(1, Math.floor(filter.limit))}` : '';
    const rows = await this.db.all<OperationRow>(`${OP_SELECT}${where} ORDER BY o.updated_at DESC, o.id DESC${limit}`, params);
    return rows.map((r) => mapOperation(r, []));
  }

  async listDrafts(): Promise<Operation[]> {
    return this.listOperations({ status: 'draft' });
  }

  async saveDraft(op: Operation): Promise<void> {
    const now = nowIso();
    await this.db.transaction(async (tx) => {
      await tx.run(
        `UPDATE operation SET operation_date = ?, origin_warehouse = ?, destination_warehouse = ?,
           requester_name = ?, authorizer_name = ?, clerk_name = ?, signatures = ?, updated_at = ?
         WHERE id = ?`,
        [
          op.operationDate,
          op.originWarehouse,
          op.destinationWarehouse,
          op.requesterName,
          op.authorizerName,
          op.clerkName,
          JSON.stringify(op.signatures ?? {}),
          now,
          op.id,
        ],
      );
      await tx.run('DELETE FROM operation_item WHERE operation_id = ?', [op.id]);
      for (let i = 0; i < op.items.length; i++) {
        const it = op.items[i];
        await tx.run(
          `INSERT INTO operation_item (operation_id, position, code, description, quantity, unit, cost_center, application, unit_price, source, warehouse_id)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            op.id,
            i + 1,
            it.code ?? '',
            it.description ?? '',
            it.quantity ?? 0,
            it.unit ?? '',
            it.costCenter ?? '',
            it.application ?? '',
            it.unitPrice ?? null,
            it.source ?? 'stock',
            it.warehouseId ?? null,
          ],
        );
      }
    });
    op.updatedAt = now;
  }

  async updateOperationFields(id: number, patch: OperationPatch): Promise<void> {
    const sets: string[] = [];
    const params: SqlParam[] = [];
    const add = (col: string, val: SqlParam) => {
      sets.push(`${col} = ?`);
      params.push(val);
    };
    if (patch.status !== undefined) add('status', patch.status);
    if (patch.operationDate !== undefined) add('operation_date', patch.operationDate);
    if (patch.originWarehouse !== undefined) add('origin_warehouse', patch.originWarehouse);
    if (patch.destinationWarehouse !== undefined) add('destination_warehouse', patch.destinationWarehouse);
    if (patch.requesterName !== undefined) add('requester_name', patch.requesterName);
    if (patch.authorizerName !== undefined) add('authorizer_name', patch.authorizerName);
    if (patch.clerkName !== undefined) add('clerk_name', patch.clerkName);
    if (patch.signatures !== undefined) add('signatures', JSON.stringify(patch.signatures));
    if (patch.generatedFilePath !== undefined) add('generated_file_path', patch.generatedFilePath);
    if (patch.stockApplied !== undefined) add('stock_applied', patch.stockApplied ? 1 : 0);
    if (patch.stockEffect !== undefined) add('stock_effect_json', patch.stockEffect === null ? null : JSON.stringify(patch.stockEffect));
    if (patch.finalizedAt !== undefined) add('finalized_at', patch.finalizedAt);
    if (patch.sentAt !== undefined) add('sent_at', patch.sentAt);
    add('updated_at', patch.updatedAt ?? nowIso());
    params.push(id);
    await this.db.run(`UPDATE operation SET ${sets.join(', ')} WHERE id = ?`, params);
  }

  async distinctCostCenters(limit = 8): Promise<string[]> {
    const rows = await this.db.all<{ cost_center: string }>(
      `SELECT cost_center FROM operation_item WHERE TRIM(cost_center) <> ''
       GROUP BY cost_center ORDER BY COUNT(*) DESC, cost_center LIMIT ?`,
      [limit],
    );
    return rows.map((r) => r.cost_center);
  }

  async addBackup(meta: { createdAt: string; reason: string; operationId: number | null; filePath: string }): Promise<number> {
    const res = await this.db.run(
      'INSERT INTO stock_backup (created_at, reason, operation_id, file_path) VALUES (?, ?, ?, ?)',
      [meta.createdAt, meta.reason, meta.operationId, meta.filePath],
    );
    return res.lastInsertRowId;
  }

  async listBackups(): Promise<StockBackup[]> {
    const rows = await this.db.all<{ id: number; created_at: string; reason: string; operation_id: number | null; file_path: string }>(
      'SELECT * FROM stock_backup ORDER BY id DESC',
    );
    return rows.map((r) => ({
      id: r.id,
      createdAt: r.created_at,
      reason: r.reason,
      operationId: r.operation_id,
      filePath: r.file_path,
    }));
  }

  async deleteBackupRow(id: number): Promise<void> {
    await this.db.run('DELETE FROM stock_backup WHERE id = ?', [id]);
  }

  async getTemplate(kind: TemplateKind): Promise<DocTemplate | null> {
    const row = await this.db.get<{ id: number; kind: TemplateKind; file_path: string; cell_mapping_json: string }>(
      'SELECT * FROM doc_template WHERE kind = ?',
      [kind],
    );
    if (!row) return null;
    return { id: row.id, kind: row.kind, filePath: row.file_path, cellMappingJson: row.cell_mapping_json };
  }

  async upsertTemplate(kind: TemplateKind, filePath: string, cellMappingJson: string): Promise<void> {
    await this.db.run(
      `INSERT INTO doc_template (kind, file_path, cell_mapping_json) VALUES (?, ?, ?)
       ON CONFLICT(kind) DO UPDATE SET file_path = excluded.file_path, cell_mapping_json = excluded.cell_mapping_json`,
      [kind, filePath, cellMappingJson],
    );
  }
}

export type { ImportMapping };
