import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { join } from 'node:path';
import { registerTestCleanup } from '@zgeoff/testing';
import { createTempDir } from '@zgeoff/testing/fs';
import { buildMockFleetEntry } from './build-mock-fleet-entry';
import { openTestStateStore } from './open-test-state-store';

function setupTest() {
  const temporaryDirectory = createTempDir('atc-test-state-store-');

  return { dbPath: join(temporaryDirectory.path, 'state.db') };
}

test('it starts a new database with the migration ledger of the run template', async () => {
  const ctx = setupTest();

  const store = await openTestStateStore(ctx.dbPath);

  registerTestCleanup(() => store.stop());

  const template = new Database(process.env['ATC_TEST_STATE_TEMPLATE'], { readonly: true });

  registerTestCleanup(() => {
    template.close();
  });

  const opened = new Database(ctx.dbPath, { readonly: true });

  registerTestCleanup(() => {
    opened.close();
  });

  expect(opened.query('SELECT name FROM kysely_migration ORDER BY name').all()).toStrictEqual(
    template.query('SELECT name FROM kysely_migration ORDER BY name').all(),
  );
});

test('it keeps the rows of a database that already exists', async () => {
  const ctx = setupTest();

  const first = await openTestStateStore(ctx.dbPath);

  const entry = buildMockFleetEntry();

  await first.writeFleet([entry]);
  await first.stop();

  const second = await openTestStateStore(ctx.dbPath);

  registerTestCleanup(() => second.stop());

  expect(second.loadFleet()).resolves.toStrictEqual([entry]);
});
