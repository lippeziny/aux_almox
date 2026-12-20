import * as SQLite from 'expo-sqlite';
import type { SqlDb, SqlParam } from './sql';

function wrap(db: SQLite.SQLiteDatabase): SqlDb {
  const adapter: SqlDb = {
    exec: (sql) => db.execAsync(sql),
    run: async (sql, params = []) => {
      const r = await db.runAsync(sql, params as SQLite.SQLiteBindValue[]);
      return { changes: r.changes, lastInsertRowId: r.lastInsertRowId };
    },
    all: async <T,>(sql: string, params: SqlParam[] = []) =>
      db.getAllAsync<T>(sql, params as SQLite.SQLiteBindValue[]),
    get: async <T,>(sql: string, params: SqlParam[] = []) =>
      db.getFirstAsync<T>(sql, params as SQLite.SQLiteBindValue[]),
    transaction: async <T,>(fn: (tx: SqlDb) => Promise<T>): Promise<T> => {
      let result!: T;
      await db.withExclusiveTransactionAsync(async (txn) => {
        result = await fn(wrap(txn as unknown as SQLite.SQLiteDatabase));
      });
      return result;
    },
  };
  return adapter;
}

export async function openExpoDb(name = 'almoxarife.db'): Promise<SqlDb> {
  const db = await SQLite.openDatabaseAsync(name);
  await db.execAsync('PRAGMA journal_mode = WAL;');
  await db.execAsync('PRAGMA foreign_keys = ON;');
  return wrap(db);
}
