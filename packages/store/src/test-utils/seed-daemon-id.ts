import { Database } from 'bun:sqlite';
import { randomUUID } from 'node:crypto';

export interface DaemonIDSeedDeps {
  readonly dbPath: string;
}

export function seedDaemonID(
  deps: DaemonIDSeedDeps,
  input: { readonly daemonID?: string } = {},
): string {
  const daemonID = input.daemonID ?? randomUUID();

  const db = new Database(deps.dbPath);

  // A test's copy never outlives a crash, and a synced write and close cost a test 30 ms on disk.
  db.run('PRAGMA synchronous = OFF;');

  try {
    // The migration draws the id only on a database's first open.
    db.run("UPDATE prefs SET value = ? WHERE key = 'daemon_id'", [daemonID]);
  } finally {
    db.close();
  }

  return daemonID;
}
