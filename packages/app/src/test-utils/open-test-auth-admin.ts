import { existsSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { openATCAuthAdmin, openEventDatabase } from '@atc/mcp';
import { createMigratedAuthDB } from '@atc/mcp/test-utils/create-migrated-auth-db';
import { systemClock } from '@zgeoff/std';
import { registerTestCleanup } from '@zgeoff/testing';
import { openMCPAuthDatabase } from '../mcp/open-mcp-auth-database';
import { seedATCPasskey } from './seed-atc-passkey';
import type { ATCPasskeyRow } from './seed-atc-passkey';

// A new database starts as a copy of the run's migrated template, so no test pays for the
// migrations; an existing one stays as it is.
export async function openTestAuthAdmin(dbPath: string) {
  if (!existsSync(dbPath)) {
    mkdirSync(dirname(dbPath), { recursive: true });

    await createMigratedAuthDB(dbPath);
  }

  const sqlite = openMCPAuthDatabase(dbPath);

  registerTestCleanup(() => {
    sqlite.close();
  });

  const admin = await openATCAuthAdmin(sqlite, systemClock);

  registerTestCleanup(() => admin.close());

  const events = openEventDatabase(sqlite);

  registerTestCleanup(() => events.destroy());

  return {
    admin,

    events,

    seedPasskey: (row: ATCPasskeyRow): void => {
      seedATCPasskey(sqlite, row);
    },
    countEnrollmentTokens: (): number =>
      sqlite.query('select token_hash from "atc_enrollment_token"').all().length,
  };
}
