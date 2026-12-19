import fs from 'fs';
import path from 'path';
import { openSqliteDatabase, SqliteDatabase } from './sqliteCompat';

export interface DbContext {
  raw: SqliteDatabase;
  dbPath: string;
  backupDir: string;
  close: () => void;
}

export function openDatabase(dbPath: string, backupDir: string): DbContext {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  fs.mkdirSync(backupDir, { recursive: true });

  const raw = openSqliteDatabase(dbPath);
  raw.pragma('journal_mode = WAL');
  raw.pragma('foreign_keys = ON');
  raw.pragma('busy_timeout = 5000');
  raw.pragma('synchronous = NORMAL');

  return {
    raw,
    dbPath,
    backupDir,
    close: () => {
      if (raw.open) raw.close();
    },
  };
}
