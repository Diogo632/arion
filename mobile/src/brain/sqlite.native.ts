// Banco SQLite do celular (expo-sqlite), arquivo arion.db na pasta do app (some só se o app for desinstalado).
import * as SQLite from 'expo-sqlite';

import { DocStore, type Backend } from './docstore';

let store: Promise<DocStore> | null = null;

export function openDocStore(): Promise<DocStore> {
  if (!store) {
    store = (async () => {
      const db = await SQLite.openDatabaseAsync('arion.db');
      await db.execAsync('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
      const backend: Backend = {
        exec: (sql) => db.execAsync(sql),
        run: async (sql, params = []) => {
          const r = await db.runAsync(sql, params as SQLite.SQLiteBindParams);
          return { changes: r.changes };
        },
        all: (sql, params = []) => db.getAllAsync(sql, params as SQLite.SQLiteBindParams),
        transaction: (task) => db.withTransactionAsync(task),
      };
      return new DocStore(backend);
    })();
  }
  return store;
}
