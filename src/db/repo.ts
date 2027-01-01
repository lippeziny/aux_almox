import type { SqlDb, SqlParam } from './sql';
import type {
  CostCenter,
  CustomTemplate,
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
  RequesterMode,
  SapItem,
  SearchResult,
  Site,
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
  sourceSheet?: string;
  sourceRow?: number;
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
  originScope?: string;
  destinationWarehouse?: string;
  requesterName?: string;
  requesterMode?: RequesterMode | '';
  requesterText?: string;
  requesterSignature?: string | null;
  authorizerName?: string;
  clerkName?: string;
  signatures?: OperationSignatures;
  headerSnapshotJson?: string;
  documentNumber?: string | null;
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
  documentNumber?: string;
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
  origin_scope?: string;
  destination_warehouse: string;
  requester_name: string;
  requester_mode?: string;
  requester_text?: string;
  requester_signature?: string | null;
  authorizer_name: string;
  clerk_name: string;
  signatures: string;
  header_snapshot_json?: string;
  document_number?: string | null;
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
    originScope: row.origin_scope ?? 'all',
    destinationWarehouse: row.destination_warehouse ?? '',
    requesterName: row.requester_name ?? '',
    requesterMode: (row.requester_mode as RequesterMode | '' | undefined) ?? '',
    requesterText: row.requester_text ?? '',
    requesterSignature: row.requester_signature ?? null,
    authorizerName: row.authorizer_name ?? '',
    clerkName: row.clerk_name ?? '',
    signatures: parseJson<OperationSignatures>(row.signatures, {}),
    headerSnapshotJson: row.header_snapshot_json ?? '',
    documentNumber: row.document_number ?? null,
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

function mapWarehouse(row: {
  id: number;
  name: string;
  nickname?: string | null;
  active: number;
  managed: number;
  site_id?: number | null;
  source?: string;
}): Warehouse {
  return {
    id: row.id,
    name: row.name,
    nickname: row.nickname ?? '',
    active: !!row.active,
    managed: !!row.managed,
    siteId: row.site_id === null || row.site_id === undefined ? null : Number(row.site_id),
    source: row.source === 'manual' ? 'manual' : 'imported',
  };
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

  async listWarehouses(activeOnly = false, managedOnly = false): Promise<Warehouse[]> {
    const conds: string[] = [];
    if (activeOnly) conds.push('active = 1');
    if (managedOnly) conds.push('managed = 1');
    const where = conds.length ? ` WHERE ${conds.join(' AND ')}` : '';
    const order = activeOnly ? 'name COLLATE NOCASE' : 'active DESC, name COLLATE NOCASE';
    const rows = await this.db.all<{ id: number; name: string; active: number; managed: number }>(
      `SELECT id, name, nickname, active, managed, site_id, source FROM warehouse${where} ORDER BY ${order}`,
    );
    return rows.map(mapWarehouse);
  }

  async getWarehouse(id: number): Promise<Warehouse | null> {
    const row = await this.db.get<{ id: number; name: string; nickname: string; active: number; managed: number }>(
      'SELECT id, name, nickname, active, managed, site_id, source FROM warehouse WHERE id = ?',
      [id],
    );
    return row ? mapWarehouse(row) : null;
  }

  async findWarehouseByName(name: string): Promise<Warehouse | null> {
    const clean = (name ?? '').trim();
    if (!clean) return null;
    const row = await this.db.get<{ id: number; name: string; nickname: string; active: number; managed: number }>(
      'SELECT id, name, nickname, active, managed, site_id, source FROM warehouse WHERE name = ? COLLATE NOCASE',
      [clean],
    );
    return row ? mapWarehouse(row) : null;
  }

  async setWarehouseManaged(id: number, managed: boolean): Promise<void> {
    await this.db.run('UPDATE warehouse SET managed = ? WHERE id = ?', [managed ? 1 : 0, id]);
  }

  async addWarehouse(
    name: string,
    input: { siteId?: number | null; managed?: boolean; active?: boolean; nickname?: string } = {},
  ): Promise<Warehouse> {
    const clean = (name ?? '').trim();
    if (!clean) throw new Error('Informe o nome do depósito.');
    const dup = await this.db.get<{ id: number }>('SELECT id FROM warehouse WHERE name = ? COLLATE NOCASE', [clean]);
    if (dup) throw new Error('Já existe um depósito com esse nome.');
    const nickname = (input.nickname ?? '').trim();
    const res = await this.db.run(
      "INSERT INTO warehouse (name, nickname, active, managed, site_id, source) VALUES (?, ?, ?, ?, ?, 'manual')",
      [clean, nickname, input.active === false ? 0 : 1, input.managed ? 1 : 0, input.siteId ?? null],
    );
    return {
      id: res.lastInsertRowId,
      name: clean,
      nickname,
      active: input.active !== false,
      managed: !!input.managed,
      siteId: input.siteId ?? null,
      source: 'manual',
    };
  }

  async setWarehouseNickname(id: number, nickname: string): Promise<void> {
    await this.db.run('UPDATE warehouse SET nickname = ? WHERE id = ?', [(nickname ?? '').trim(), id]);
  }

  async setWarehouseSite(id: number, siteId: number | null): Promise<void> {
    await this.db.run('UPDATE warehouse SET site_id = ? WHERE id = ?', [siteId, id]);
  }

  async listSites(): Promise<Site[]> {
    return this.db.all<Site>('SELECT id, name FROM site ORDER BY name COLLATE NOCASE');
  }

  async addSite(name: string): Promise<Site> {
    const clean = (name ?? '').trim();
    if (!clean) throw new Error('Informe o nome da obra.');
    const dup = await this.db.get<{ id: number }>('SELECT id FROM site WHERE name = ? COLLATE NOCASE', [clean]);
    if (dup) throw new Error('Já existe uma obra com esse nome.');
    const res = await this.db.run('INSERT INTO site (name) VALUES (?)', [clean]);
    return { id: res.lastInsertRowId, name: clean };
  }

  async renameSite(id: number, name: string): Promise<void> {
    const clean = (name ?? '').trim();
    if (!clean) throw new Error('Informe o nome da obra.');
    const dup = await this.db.get<{ id: number }>('SELECT id FROM site WHERE name = ? COLLATE NOCASE AND id <> ?', [clean, id]);
    if (dup) throw new Error('Já existe uma obra com esse nome.');
    await this.db.run('UPDATE site SET name = ? WHERE id = ?', [clean, id]);
  }

  async deleteSite(id: number): Promise<void> {
    await this.db.transaction(async (tx) => {
      await tx.run('UPDATE cost_center SET site_id = NULL WHERE site_id = ?', [id]);
      await tx.run('UPDATE warehouse SET site_id = NULL WHERE site_id = ?', [id]);
      await tx.run('DELETE FROM site WHERE id = ?', [id]);
    });
  }

  async listCostCenters(): Promise<CostCenter[]> {
    const rows = await this.db.all<{ id: number; code: string; name: string; description: string; site_id: number | null; site_name: string | null }>(
      "SELECT c.id, c.code, c.name, c.description, c.site_id, s.name AS site_name FROM cost_center c LEFT JOIN site s ON s.id = c.site_id ORDER BY COALESCE(s.name, '') COLLATE NOCASE, c.code COLLATE NOCASE, c.name COLLATE NOCASE",
    );
    return rows.map((r) => ({
      id: r.id,
      name: r.code || r.name,
      code: r.code || r.name,
      description: r.description ?? '',
      siteId: r.site_id === null ? null : Number(r.site_id),
      siteName: r.site_name ?? undefined,
    }));
  }

  async addCostCenter(name: string): Promise<CostCenter> {
    const clean = (name ?? '').trim();
    if (!clean) throw new Error('Informe o nome da obra ou centro de custo.');
    const dup = await this.db.get<{ id: number }>('SELECT id FROM cost_center WHERE name = ? COLLATE NOCASE OR code = ? COLLATE NOCASE', [clean, clean]);
    if (dup) throw new Error('Já existe uma obra ou centro de custo com esse nome.');
    const res = await this.db.run('INSERT INTO cost_center (name, code, description) VALUES (?, ?, ?)', [clean, clean, '']);
    return { id: res.lastInsertRowId, name: clean, code: clean, description: '', siteId: null };
  }

  async addCostCenterFull(input: { siteId: number; code: string; description?: string }): Promise<CostCenter> {
    const code = (input.code ?? '').trim();
    if (!code) throw new Error('Informe o código do centro de custo.');
    const site = await this.db.get<{ id: number; name: string }>('SELECT id, name FROM site WHERE id = ?', [input.siteId]);
    if (!site) throw new Error('Escolha a obra do centro de custo.');
    const dup = await this.db.get<{ id: number }>('SELECT id FROM cost_center WHERE code = ? COLLATE NOCASE AND site_id = ?', [code, input.siteId]);
    if (dup) throw new Error('Esta obra já tem um centro de custo com esse código.');
    const desc = (input.description ?? '').trim();
    const res = await this.db.run('INSERT INTO cost_center (name, code, description, site_id) VALUES (?, ?, ?, ?)', [code, code, desc, input.siteId]);
    return { id: res.lastInsertRowId, name: code, code, description: desc, siteId: input.siteId, siteName: site.name };
  }

  async updateCostCenter(id: number, input: { code: string; description?: string; siteId?: number | null }): Promise<void> {
    const code = (input.code ?? '').trim();
    if (!code) throw new Error('Informe o código do centro de custo.');
    const cur = await this.db.get<{ site_id: number | null }>('SELECT site_id FROM cost_center WHERE id = ?', [id]);
    const siteId = input.siteId === undefined ? cur?.site_id ?? null : input.siteId;
    const dup = await this.db.get<{ id: number }>('SELECT id FROM cost_center WHERE code = ? COLLATE NOCASE AND id <> ?', [code, id]);
    if (dup) throw new Error('Já existe um centro de custo com esse código.');
    await this.db.run('UPDATE cost_center SET name = ?, code = ?, description = ?, site_id = ? WHERE id = ?', [
      code, code, (input.description ?? '').trim(), siteId, id,
    ]);
  }

  async renameCostCenter(id: number, name: string): Promise<void> {
    const clean = (name ?? '').trim();
    if (!clean) throw new Error('Informe o nome da obra ou centro de custo.');
    const dup = await this.db.get<{ id: number }>('SELECT id FROM cost_center WHERE (name = ? COLLATE NOCASE OR code = ? COLLATE NOCASE) AND id <> ?', [clean, clean, id]);
    if (dup) throw new Error('Já existe uma obra ou centro de custo com esse nome.');
    await this.db.run('UPDATE cost_center SET name = ?, code = ? WHERE id = ?', [clean, clean, id]);
  }

  async deleteCostCenter(id: number): Promise<void> {
    await this.db.run('DELETE FROM cost_center WHERE id = ?', [id]);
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

  async countStockItems(managedOnly = true): Promise<number> {
    const row = await this.db.get<{ n: number }>(
      managedOnly
        ? 'SELECT COUNT(*) AS n FROM stock_item si JOIN warehouse w ON w.id = si.warehouse_id WHERE w.managed = 1'
        : 'SELECT COUNT(*) AS n FROM stock_item',
    );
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
      original_file_path?: string | null;
    }>('SELECT * FROM import_log WHERE kind = ? ORDER BY id DESC LIMIT 1', [kind]);
    if (!row) return null;
    return {
      id: row.id,
      kind: row.kind,
      fileName: row.file_name,
      importedAt: row.imported_at,
      columnMappingJson: row.column_mapping_json,
      rowCount: row.row_count,
      originalFilePath: row.original_file_path ?? null,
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

  async replaceStock(
    rows: StockImportRow[],
    meta: { fileName: string; mappingJson: string; originalFilePath?: string | null; managedNames?: string[] | null },
  ): Promise<{ imported: number; warehouses: number }> {
    return this.db.transaction(async (tx) => {
      await tx.run('DELETE FROM stock_item');
      const existing = await tx.all<{ id: number; name: string; managed: number }>(
        'SELECT id, name, managed FROM warehouse',
      );
      const whMap = new Map<string, number>();
      for (const w of existing) whMap.set(w.name.toLowerCase(), w.id);
      const managedSet = meta.managedNames ? new Set(meta.managedNames.map((n) => n.trim().toLowerCase())) : null;
      const touched = new Set<string>();
      const prepared: {
        code: string;
        description: string;
        norm: string;
        quantity: number;
        unit: string;
        wid: number;
        sheet: string;
        row: number | null;
      }[] = [];
      for (const r of rows) {
        const whName = r.warehouseName.trim();
        const key = whName.toLowerCase();
        let wid = whMap.get(key);
        const isManaged = managedSet ? managedSet.has(key) : null;
        if (wid === undefined) {
          const managed = isManaged === null ? 1 : isManaged ? 1 : 0;
          const res = await tx.run("INSERT INTO warehouse (name, active, managed, source) VALUES (?, 1, ?, 'imported')", [whName, managed]);
          wid = res.lastInsertRowId;
          whMap.set(key, wid);
        } else if (isManaged !== null) {
          await tx.run('UPDATE warehouse SET managed = ? WHERE id = ?', [isManaged ? 1 : 0, wid]);
        }
        touched.add(key);
        prepared.push({
          code: r.code,
          description: r.description,
          norm: normalizeText(r.description),
          quantity: r.quantity,
          unit: r.unit ?? '',
          wid,
          sheet: r.sourceSheet ?? '',
          row: r.sourceRow ?? null,
        });
      }
      if (managedSet) {
        for (const w of existing) {
          if (!touched.has(w.name.toLowerCase())) {
            await tx.run('UPDATE warehouse SET managed = 0 WHERE id = ?', [w.id]);
          }
        }
      }
      const CHUNK = 50;
      for (let i = 0; i < prepared.length; i += CHUNK) {
        const chunk = prepared.slice(i, i + CHUNK);
        const placeholders = chunk.map(() => '(?, ?, ?, ?, ?, ?, ?, ?)').join(', ');
        const params: SqlParam[] = [];
        for (const r of chunk) {
          params.push(r.code, r.description, r.norm, r.quantity, r.unit, r.wid, r.sheet, r.row);
        }
        await tx.run(
          `INSERT INTO stock_item (code, description, description_norm, quantity, unit, warehouse_id, source_sheet, source_row)
           VALUES ${placeholders}
           ON CONFLICT(code, warehouse_id) DO UPDATE SET
             description = excluded.description,
             description_norm = excluded.description_norm,
             quantity = excluded.quantity,
             unit = excluded.unit,
             source_sheet = excluded.source_sheet,
             source_row = excluded.source_row`,
          params,
        );
      }
      await tx.run(
        'INSERT INTO import_log (kind, file_name, imported_at, column_mapping_json, row_count, original_file_path) VALUES (?, ?, ?, ?, ?, ?)',
        ['stock', meta.fileName, nowIso(), meta.mappingJson, prepared.length, meta.originalFilePath ?? null],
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
             NULL AS unitPrice, si.warehouse_id AS warehouseId, COALESCE(NULLIF(w.nickname, ''), w.name) AS warehouseName, 'stock' AS source
      FROM stock_item si JOIN warehouse w ON w.id = si.warehouse_id
      WHERE w.active = 1 AND w.managed = 1${where}
        AND ((si.code LIKE ? ESCAPE '\\' OR si.code LIKE ? ESCAPE '\\') OR (${descConds}))
      ORDER BY CASE WHEN si.code = ? THEN 0 WHEN si.code LIKE ? ESCAPE '\\' THEN 1 WHEN si.code LIKE ? ESCAPE '\\' THEN 2 ELSE 3 END,
               si.code COLLATE NOCASE, COALESCE(NULLIF(w.nickname, ''), w.name) COLLATE NOCASE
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

  async allocateDocumentNumber(type: OperationType, year: number): Promise<number> {
    return this.db.transaction(async (tx) => {
      const row = await tx.get<{ last_number: number }>(
        'SELECT last_number FROM doc_sequence WHERE type = ? AND year = ?',
        [type, year],
      );
      const next = (row ? Number(row.last_number) : 0) + 1;
      if (row) {
        await tx.run('UPDATE doc_sequence SET last_number = ? WHERE type = ? AND year = ?', [next, type, year]);
      } else {
        await tx.run('INSERT INTO doc_sequence (type, year, last_number) VALUES (?, ?, ?)', [type, year, next]);
      }
      return next;
    });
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
    if (filter.documentNumber && filter.documentNumber.trim()) {
      conds.push(`document_number LIKE ? ESCAPE '\\'`);
      params.push(`%${escapeLike(filter.documentNumber.trim())}%`);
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
        `UPDATE operation SET operation_date = ?, origin_warehouse = ?, origin_scope = ?, destination_warehouse = ?,
           requester_name = ?, requester_mode = ?, requester_text = ?, requester_signature = ?,
           authorizer_name = ?, clerk_name = ?, signatures = ?, header_snapshot_json = ?, updated_at = ?
         WHERE id = ?`,
        [
          op.operationDate,
          op.originWarehouse,
          op.originScope ?? 'all',
          op.destinationWarehouse,
          op.requesterName,
          op.requesterMode ?? '',
          op.requesterText ?? '',
          op.requesterSignature ?? null,
          op.authorizerName,
          op.clerkName,
          JSON.stringify(op.signatures ?? {}),
          op.headerSnapshotJson ?? '',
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
    if (patch.originScope !== undefined) add('origin_scope', patch.originScope);
    if (patch.destinationWarehouse !== undefined) add('destination_warehouse', patch.destinationWarehouse);
    if (patch.requesterName !== undefined) add('requester_name', patch.requesterName);
    if (patch.requesterMode !== undefined) add('requester_mode', patch.requesterMode);
    if (patch.requesterText !== undefined) add('requester_text', patch.requesterText);
    if (patch.requesterSignature !== undefined) add('requester_signature', patch.requesterSignature);
    if (patch.authorizerName !== undefined) add('authorizer_name', patch.authorizerName);
    if (patch.clerkName !== undefined) add('clerk_name', patch.clerkName);
    if (patch.signatures !== undefined) add('signatures', JSON.stringify(patch.signatures));
    if (patch.headerSnapshotJson !== undefined) add('header_snapshot_json', patch.headerSnapshotJson);
    if (patch.documentNumber !== undefined) add('document_number', patch.documentNumber);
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

  async deleteDraftOperation(id: number): Promise<boolean> {
    const row = await this.db.get<{ status: string }>('SELECT status FROM operation WHERE id = ?', [id]);
    if (!row) return false;
    if (row.status !== 'draft') throw new Error('Só é possível excluir operações em rascunho.');
    const res = await this.db.run("DELETE FROM operation WHERE id = ? AND status = 'draft'", [id]);
    return res.changes > 0;
  }

  async exportStockRows(): Promise<
    { code: string; description: string; quantity: number; unit: string; warehouseName: string; managed: boolean; sourceSheet: string; sourceRow: number | null }[]
  > {
    const rows = await this.db.all<{
      code: string;
      description: string;
      quantity: number;
      unit: string;
      warehouse_name: string;
      managed: number;
      source_sheet: string;
      source_row: number | null;
    }>(
      `SELECT si.code, si.description, si.quantity, si.unit, w.name AS warehouse_name, w.managed,
              si.source_sheet, si.source_row
       FROM stock_item si JOIN warehouse w ON w.id = si.warehouse_id`,
    );
    return rows.map((r) => ({
      code: r.code,
      description: r.description,
      quantity: Number(r.quantity) || 0,
      unit: r.unit ?? '',
      warehouseName: r.warehouse_name,
      managed: !!r.managed,
      sourceSheet: r.source_sheet ?? '',
      sourceRow: r.source_row ?? null,
    }));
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
    const row = await this.db.get<{ id: number; kind: TemplateKind; file_path: string; cell_mapping_json: string; header_values_json?: string; signature_boxes_json?: string }>(
      'SELECT * FROM doc_template WHERE kind = ?',
      [kind],
    );
    if (!row) return null;
    return {
      id: row.id,
      kind: row.kind,
      filePath: row.file_path,
      cellMappingJson: row.cell_mapping_json,
      headerValuesJson: row.header_values_json ?? '',
      signatureBoxesJson: row.signature_boxes_json ?? '',
    };
  }

  async upsertTemplate(kind: TemplateKind, filePath: string, cellMappingJson: string, headerValuesJson?: string, signatureBoxesJson?: string): Promise<void> {
    if (headerValuesJson !== undefined || signatureBoxesJson !== undefined) {
      await this.db.run(
        "INSERT INTO doc_template (kind, file_path, cell_mapping_json, header_values_json, signature_boxes_json) VALUES (?, ?, ?, ?, ?) ON CONFLICT(kind) DO UPDATE SET file_path = excluded.file_path, cell_mapping_json = excluded.cell_mapping_json, header_values_json = excluded.header_values_json, signature_boxes_json = excluded.signature_boxes_json",
        [kind, filePath, cellMappingJson, headerValuesJson ?? '', signatureBoxesJson ?? ''],
      );
      return;
    }
    await this.db.run(
      "INSERT INTO doc_template (kind, file_path, cell_mapping_json) VALUES (?, ?, ?) ON CONFLICT(kind) DO UPDATE SET file_path = excluded.file_path, cell_mapping_json = excluded.cell_mapping_json",
      [kind, filePath, cellMappingJson],
    );
  }

  async updateTemplateHeaders(kind: TemplateKind, headerValuesJson: string): Promise<void> {
    await this.db.run('UPDATE doc_template SET header_values_json = ? WHERE kind = ?', [headerValuesJson, kind]);
  }

  async updateTemplateSignatureBoxes(kind: TemplateKind, signatureBoxesJson: string): Promise<void> {
    await this.db.run('UPDATE doc_template SET signature_boxes_json = ? WHERE kind = ?', [signatureBoxesJson, kind]);
  }

  async listCustomTemplates(kind?: TemplateKind): Promise<CustomTemplate[]> {
    const rows = kind
      ? await this.db.all<{ id: number; kind: TemplateKind; name: string; file_path: string; tags_json: string; header_values_json: string; signature_boxes_json?: string; created_at: string }>(
          'SELECT * FROM custom_template WHERE kind = ? ORDER BY id DESC',
          [kind],
        )
      : await this.db.all<{ id: number; kind: TemplateKind; name: string; file_path: string; tags_json: string; header_values_json: string; signature_boxes_json?: string; created_at: string }>(
          'SELECT * FROM custom_template ORDER BY id DESC',
        );
    return rows.map((r) => ({
      id: r.id,
      kind: r.kind,
      name: r.name,
      filePath: r.file_path,
      tagsJson: r.tags_json,
      headerValuesJson: r.header_values_json,
      signatureBoxesJson: r.signature_boxes_json ?? '',
      createdAt: r.created_at,
    }));
  }

  async addCustomTemplate(input: {
    kind: TemplateKind;
    name: string;
    filePath: string;
    tagsJson: string;
    headerValuesJson: string;
    signatureBoxesJson?: string;
    createdAt?: string;
  }): Promise<CustomTemplate> {
    const createdAt = input.createdAt ?? nowIso();
    const signatureBoxesJson = input.signatureBoxesJson ?? '';
    const res = await this.db.run(
      'INSERT INTO custom_template (kind, name, file_path, tags_json, header_values_json, signature_boxes_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      [input.kind, input.name.trim(), input.filePath, input.tagsJson, input.headerValuesJson, signatureBoxesJson, createdAt],
    );
    return { id: res.lastInsertRowId, kind: input.kind, name: input.name.trim(), filePath: input.filePath, tagsJson: input.tagsJson, headerValuesJson: input.headerValuesJson, signatureBoxesJson, createdAt };
  }

  async updateCustomTemplate(id: number, patch: { name?: string; headerValuesJson?: string; signatureBoxesJson?: string }): Promise<void> {
    const sets: string[] = [];
    const params: SqlParam[] = [];
    if (patch.name !== undefined) { sets.push('name = ?'); params.push(patch.name.trim()); }
    if (patch.headerValuesJson !== undefined) { sets.push('header_values_json = ?'); params.push(patch.headerValuesJson); }
    if (patch.signatureBoxesJson !== undefined) { sets.push('signature_boxes_json = ?'); params.push(patch.signatureBoxesJson); }
    if (sets.length === 0) return;
    params.push(id);
    await this.db.run('UPDATE custom_template SET ' + sets.join(', ') + ' WHERE id = ?', params);
  }

  async deleteCustomTemplate(id: number): Promise<void> {
    await this.db.run('DELETE FROM custom_template WHERE id = ?', [id]);
  }

}

export type { ImportMapping };
