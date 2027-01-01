import type { SqlDb } from './sql';

export interface Migration {
  version: number;
  name: string;
  sql: string;
}

export const MIGRATIONS: Migration[] = [
  {
    version: 1,
    name: 'initial-schema',
    sql: `
CREATE TABLE IF NOT EXISTS warehouse (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE COLLATE NOCASE,
  active INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS stock_item (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL,
  description TEXT NOT NULL,
  description_norm TEXT NOT NULL,
  quantity REAL NOT NULL DEFAULT 0,
  unit TEXT NOT NULL DEFAULT '',
  warehouse_id INTEGER NOT NULL REFERENCES warehouse(id) ON DELETE CASCADE,
  UNIQUE (code, warehouse_id)
);
CREATE INDEX IF NOT EXISTS idx_stock_code ON stock_item(code COLLATE NOCASE);
CREATE INDEX IF NOT EXISTS idx_stock_desc ON stock_item(description_norm);
CREATE INDEX IF NOT EXISTS idx_stock_wh ON stock_item(warehouse_id);

CREATE TABLE IF NOT EXISTS sap_item (
  code TEXT PRIMARY KEY,
  description TEXT NOT NULL,
  description_norm TEXT NOT NULL,
  unit_price REAL,
  unit TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_sap_desc ON sap_item(description_norm);

CREATE TABLE IF NOT EXISTS import_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL CHECK (kind IN ('stock', 'sap')),
  file_name TEXT NOT NULL,
  imported_at TEXT NOT NULL,
  column_mapping_json TEXT NOT NULL,
  row_count INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS doc_template (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL UNIQUE CHECK (kind IN ('requisition', 'manifest')),
  file_path TEXT NOT NULL,
  cell_mapping_json TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS operation (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  type TEXT NOT NULL CHECK (type IN ('withdrawal', 'transfer', 'manifest')),
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'finalized', 'sent_printed', 'cancelled')),
  operation_date TEXT NOT NULL,
  origin_warehouse TEXT NOT NULL DEFAULT '',
  destination_warehouse TEXT NOT NULL DEFAULT '',
  requester_name TEXT NOT NULL DEFAULT '',
  authorizer_name TEXT NOT NULL DEFAULT '',
  clerk_name TEXT NOT NULL DEFAULT '',
  signatures TEXT NOT NULL DEFAULT '{}',
  generated_file_path TEXT,
  stock_applied INTEGER NOT NULL DEFAULT 0,
  stock_effect_json TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  finalized_at TEXT,
  sent_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_operation_status ON operation(status);
CREATE INDEX IF NOT EXISTS idx_operation_type ON operation(type);
CREATE INDEX IF NOT EXISTS idx_operation_date ON operation(operation_date);
CREATE INDEX IF NOT EXISTS idx_operation_updated ON operation(updated_at);

CREATE TABLE IF NOT EXISTS operation_item (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  operation_id INTEGER NOT NULL REFERENCES operation(id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  code TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  quantity REAL NOT NULL DEFAULT 0,
  unit TEXT NOT NULL DEFAULT '',
  cost_center TEXT NOT NULL DEFAULT '',
  application TEXT NOT NULL DEFAULT '',
  unit_price REAL,
  source TEXT NOT NULL DEFAULT 'stock' CHECK (source IN ('stock', 'sap', 'manual')),
  warehouse_id INTEGER
);
CREATE INDEX IF NOT EXISTS idx_operation_item_op ON operation_item(operation_id, position);

CREATE TABLE IF NOT EXISTS stock_backup (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  created_at TEXT NOT NULL,
  reason TEXT NOT NULL,
  operation_id INTEGER,
  file_path TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS setting (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
`,
  },
  {
    version: 2,
    name: 'phase-1-1-managed-cost-centers',
    sql: `
ALTER TABLE warehouse ADD COLUMN managed INTEGER NOT NULL DEFAULT 1;
CREATE TABLE IF NOT EXISTS cost_center (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE COLLATE NOCASE
);
ALTER TABLE stock_item ADD COLUMN source_sheet TEXT NOT NULL DEFAULT '';
ALTER TABLE stock_item ADD COLUMN source_row INTEGER;
ALTER TABLE import_log ADD COLUMN original_file_path TEXT;
ALTER TABLE operation ADD COLUMN requester_mode TEXT NOT NULL DEFAULT '';
ALTER TABLE operation ADD COLUMN requester_text TEXT NOT NULL DEFAULT '';
ALTER TABLE operation ADD COLUMN requester_signature TEXT;
`,
  },
  {
    version: 3,
    name: 'phase-1-2-sites-labels',
    sql: `
CREATE TABLE IF NOT EXISTS site (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE COLLATE NOCASE
);
INSERT OR IGNORE INTO site (name) SELECT name FROM cost_center;
ALTER TABLE cost_center ADD COLUMN code TEXT NOT NULL DEFAULT '';
ALTER TABLE cost_center ADD COLUMN description TEXT NOT NULL DEFAULT '';
ALTER TABLE cost_center ADD COLUMN site_id INTEGER REFERENCES site(id) ON DELETE SET NULL;
UPDATE cost_center SET code = name WHERE code = '';
UPDATE cost_center SET site_id = (SELECT s.id FROM site s WHERE s.name = cost_center.name COLLATE NOCASE) WHERE site_id IS NULL;
ALTER TABLE warehouse ADD COLUMN site_id INTEGER REFERENCES site(id) ON DELETE SET NULL;
ALTER TABLE warehouse ADD COLUMN source TEXT NOT NULL DEFAULT 'imported' CHECK (source IN ('imported', 'manual'));
ALTER TABLE operation ADD COLUMN origin_scope TEXT NOT NULL DEFAULT 'all';
ALTER TABLE operation ADD COLUMN header_snapshot_json TEXT NOT NULL DEFAULT '';
UPDATE operation SET requester_mode = 'site' WHERE requester_mode = 'cost_center';
ALTER TABLE doc_template ADD COLUMN header_values_json TEXT NOT NULL DEFAULT '';
CREATE TABLE IF NOT EXISTS custom_template (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL CHECK (kind IN ('requisition', 'manifest')),
  name TEXT NOT NULL,
  file_path TEXT NOT NULL,
  tags_json TEXT NOT NULL DEFAULT '{}',
  header_values_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);
`,
  },
  {
    version: 4,
    name: 'phase-1-3-signatures-layout',
    sql: `
ALTER TABLE doc_template ADD COLUMN signature_boxes_json TEXT NOT NULL DEFAULT '';
ALTER TABLE custom_template ADD COLUMN signature_boxes_json TEXT NOT NULL DEFAULT '';
`,
  },
  {
    version: 5,
    name: 'phase-1-4-document-number',
    sql: `
ALTER TABLE operation ADD COLUMN document_number TEXT;
CREATE TABLE IF NOT EXISTS doc_sequence (
  type TEXT NOT NULL,
  year INTEGER NOT NULL,
  last_number INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (type, year)
);
`,
  },
  {
    version: 6,
    name: 'warehouse-nickname',
    sql: `
ALTER TABLE warehouse ADD COLUMN nickname TEXT NOT NULL DEFAULT '';
`,
  },
];

export const SCHEMA_VERSION = MIGRATIONS[MIGRATIONS.length - 1].version;

export async function migrate(db: SqlDb): Promise<void> {
  await db.exec('PRAGMA foreign_keys = ON;');
  const row = await db.get<{ user_version: number }>('PRAGMA user_version');
  const current = row?.user_version ?? 0;
  for (const migration of MIGRATIONS) {
    if (migration.version <= current) continue;
    await db.transaction(async (tx) => {
      await tx.exec(migration.sql);
      await tx.exec(`PRAGMA user_version = ${migration.version}`);
    });
  }
}
