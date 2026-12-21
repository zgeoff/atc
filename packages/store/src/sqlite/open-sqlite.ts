import { Database } from 'bun:sqlite';
import { requireOpenableSQLitePath } from './register-refused-sqlite-name';

// With no syncs option a database keeps SQLite's own setting, which syncs each commit. 'never' is
// for a database that need not outlive a power cut, such as a test's.
export type SQLiteSyncs = 'never';

interface SQLiteOptions {
  readonly strict?: boolean;

  readonly busyTimeoutMs?: number;

  // SQLite leaves foreign keys off by default.
  readonly foreignKeys?: boolean;

  readonly syncs?: SQLiteSyncs | undefined;
}

export function openSQLite(path: string, options: SQLiteOptions = {}): Database {
  requireOpenableSQLitePath(path);

  const sqlite = new Database(path, { create: true, strict: options.strict === true });

  // A reader in another process never blocks the writer.
  sqlite.run('PRAGMA journal_mode = WAL;');

  if (options.syncs === 'never') {
    sqlite.run('PRAGMA synchronous = OFF;');
  }

  if (options.busyTimeoutMs !== undefined) {
    sqlite.run(`PRAGMA busy_timeout = ${Math.trunc(options.busyTimeoutMs)};`);
  }

  if (options.foreignKeys === true) {
    sqlite.run('PRAGMA foreign_keys = ON;');
  }

  return sqlite;
}
