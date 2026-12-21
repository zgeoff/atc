import { copyFileSync, existsSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { systemClock } from '@zgeoff/std';
import { openATCAuthAdmin } from '../auth/open-atc-auth-admin';
import { openTestAuthDatabase } from './open-test-auth-database';

// A worker that finds no template in the run's test home migrates one under a name of its own
// and renames it into place, so a copy never reads a half-built file and no lock is needed.
// The test home, template and all, goes when the run ends.
export async function createMigratedAuthDB(dbPath: string): Promise<void> {
  const home = process.env['ATC_TEST_HOME'];

  if (home === undefined) {
    throw new Error('ATC_TEST_HOME is unset; run the tests through `bun run test`');
  }

  const template = join(home, 'mcp-auth-template.db');

  if (!existsSync(template)) {
    await writeTemplate(template);
  }

  copyFileSync(template, dbPath);
}

async function writeTemplate(template: string): Promise<void> {
  const building = `${template}.${process.pid}-${crypto.randomUUID()}`;
  const sqlite = openTestAuthDatabase(building);

  try {
    const admin = await openATCAuthAdmin(sqlite, systemClock);

    await admin.close();
  } finally {
    sqlite.close();
  }

  renameSync(building, template);
}
