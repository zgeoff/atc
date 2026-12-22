import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { buildSQLiteDialect } from '@zgeoff/kysely-bun-sqlite';
import { registerTestCleanup } from '@zgeoff/testing';
import { Kysely, sql } from 'kysely';
import type { StateStoreSchema } from '../sqlite/state-store-schema';
import { closeDatabase } from './close-database';

function setupTest() {
  const sqlite = new Database(':memory:');

  registerTestCleanup(() => {
    sqlite.close();
  });

  return { db: new Kysely<StateStoreSchema>({ dialect: buildSQLiteDialect(sqlite) }) };
}

test('it resolves only after every query queued before it has run', async () => {
  const ctx = setupTest();
  const ran: number[] = [];

  for (const number of [1, 2, 3]) {
    void (async () => {
      await sql`SELECT 1`.execute(ctx.db);

      ran.push(number);
    })();
  }

  await closeDatabase(ctx.db, 5000);

  expect(ran).toStrictEqual([1, 2, 3]);
});

test('it gives up on a query that never ends once its limit passes', async () => {
  const ctx = setupTest();
  const held = Promise.withResolvers<void>();

  void ctx.db.connection().execute(() => held.promise);

  await expect(closeDatabase(ctx.db, 20)).toResolve();
});
