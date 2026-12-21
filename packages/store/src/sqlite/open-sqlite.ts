import { Database } from 'bun:sqlite';
import { requireOpenableSQLitePath } from './register-refused-sqlite-name';

// 'never' is for a database that need not outlive a power cut, such as a test's.
export type SQLiteSyncs = 'checkpoints' | 'never';

interface SQLiteOptions {
  readonly strict?: boolean;

  readonly busyTimeoutMs?: number;

  // SQLite leaves foreign keys off by default.
  readonly foreignKeys?: boolean;

  readonly syncs?: SQLiteSyncs;
}

export function openSQLite(path: string, options: SQLiteOptions = {}): Database {
  requireOpenableSQLitePath(path);

  const sqlite = new Database(path, { create: true, strict: options.strict === true });

  // A reader in another process never blocks the writer.
  sqlite.run('PRAGMA journal_mode = WAL;');

  // In WAL mode NORMAL syncs at checkpoints only: a crash of the process loses no commit, and a
  // power cut can drop the last commits but never corrupts the file. FULL syncs each commit.
  const synchronous = options.syncs === 'never' ? 'OFF' : 'NORMAL';

  sqlite.run(`PRAGMA synchronous = ${synchronous};`);

  if (options.busyTimeoutMs !== undefined) {
    sqlite.run(`PRAGMA busy_timeout = ${Math.trunc(options.busyTimeoutMs)};`);
  }

  if (options.foreignKeys === true) {
    sqlite.run('PRAGMA foreign_keys = ON;');
  }

  return sqlite;
}
