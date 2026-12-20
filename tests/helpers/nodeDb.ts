import { DatabaseSync } from 'node:sqlite';
import type { SqlDb, SqlParam } from '../../src/db/sql';

export function createNodeDb(): SqlDb {
  const raw = new DatabaseSync(':memory:');
  const make = (): SqlDb => ({
    exec: async (sql: string) => {
      raw.exec(sql);
    },
    run: async (sql: string, params: SqlParam[] = []) => {
      const r = raw.prepare(sql).run(...(params as unknown as SQLInputValue[]));
      return { changes: Number(r.changes), lastInsertRowId: Number(r.lastInsertRowid) };
    },
    all: async <T,>(sql: string, params: SqlParam[] = []) =>
      raw.prepare(sql).all(...(params as unknown as SQLInputValue[])) as unknown as T[],
    get: async <T,>(sql: string, params: SqlParam[] = []) => {
      const row = raw.prepare(sql).get(...(params as unknown as SQLInputValue[]));
      return (row ?? null) as unknown as T | null;
    },
    transaction: async <T,>(fn: (tx: SqlDb) => Promise<T>) => {
      raw.exec('BEGIN IMMEDIATE');
      try {
        const result = await fn(make());
        raw.exec('COMMIT');
        return result;
      } catch (err) {
        try {
          raw.exec('ROLLBACK');
        } catch {
          // ignore
        }
        throw err;
      }
    },
  });
  return make();
}

type SQLInputValue = string | number | bigint | null | Uint8Array;
