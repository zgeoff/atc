import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { copyFileSync } from 'node:fs';
import { join } from 'node:path';
import { registerTestCleanup, updateEnv } from '@zgeoff/testing';
import { createTempDir } from '@zgeoff/testing/fs';
import { buildMockFleetEntry } from './build-mock-fleet-entry';
import { openTestStateStore } from './open-test-state-store';

function setupTest() {
  const temporaryDirectory = createTempDir('atc-test-state-store-');

  return {
    directory: temporaryDirectory.path,
    dbPath: join(temporaryDirectory.path, 'state.db'),
  };
}

test('it starts a new database as a copy of the run template', async () => {
  const ctx = setupTest();
  const template = join(ctx.directory, 'template.db');

  copyFileSync(process.env['ATC_TEST_STATE_TEMPLATE'] ?? '', template);

  const marked = new Database(template);

  marked.run('CREATE TABLE template_mark (copied INTEGER)');
  marked.close();

  updateEnv('ATC_TEST_STATE_TEMPLATE', template);

  const store = await openTestStateStore(ctx.dbPath);

  registerTestCleanup(() => store.stop());

  const opened = new Database(ctx.dbPath, { readonly: true });

  registerTestCleanup(() => {
    opened.close();
  });

  expect(
    opened.query("SELECT name FROM sqlite_master WHERE name = 'template_mark'").get(),
  ).toStrictEqual({ name: 'template_mark' });
});

test('it keeps the rows of a database that already exists', async () => {
  const ctx = setupTest();

  const first = await openTestStateStore(ctx.dbPath);

  const entry = buildMockFleetEntry();

  await first.writeFleet([entry]);
  await first.stop();

  const second = await openTestStateStore(ctx.dbPath);

  registerTestCleanup(() => second.stop());

  await expect(second.loadFleet()).resolves.toStrictEqual([entry]);
});
