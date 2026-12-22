import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { buildStubClock } from '@atc/core/test-utils/build-stub-clock';
import { buildSQLiteDialect } from '@zgeoff/kysely-bun-sqlite';
import { ignoreRejection } from '@zgeoff/std';
import { registerTestCleanup } from '@zgeoff/testing';
import { Kysely, sql } from 'kysely';
import type { StateStoreSchema } from '../sqlite/state-store-schema';
import { closeDatabase } from './close-database';

function setupTest() {
  const sqlite = new Database(':memory:');

  registerTestCleanup(() => {
    sqlite.close();
  });

  return {
    db: new Kysely<StateStoreSchema>({ dialect: buildSQLiteDialect(sqlite) }),
    clock: buildStubClock(1000),
  };
}

test('it resolves only after every query queued before it has run', async () => {
  const ctx = setupTest();
  const ran: number[] = [];

  for (const number of [1, 2, 3]) {
    ignoreRejection(
      (async () => {
        await sql`SELECT 1`.execute(ctx.db);

        ran.push(number);
      })(),
      'the test checks which queries ran',
    );
  }

  await closeDatabase(ctx.db, 5000, ctx.clock);

  expect(ran).toStrictEqual([1, 2, 3]);
  expect(ctx.clock.collectPending()).toStrictEqual([]);
});

test('it gives up on a query that never ends once its limit passes', async () => {
  const ctx = setupTest();
  const held = Promise.withResolvers<void>();

  ignoreRejection(
    ctx.db.connection().execute(() => held.promise),
    'the test closes the database under this query on purpose',
  );

  const closed = closeDatabase(ctx.db, 5000, ctx.clock);

  ctx.clock.advance(5000);

  await expect(closed).toResolve();
});
