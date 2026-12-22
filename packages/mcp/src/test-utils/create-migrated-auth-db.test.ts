import { Database } from 'bun:sqlite';
import { expect, onTestFinished, test } from 'bun:test';
import { join } from 'node:path';
import { updateEnv } from '@zgeoff/testing';
import { createTempDir } from '@zgeoff/testing/fs';
import { createMigratedAuthDB } from './create-migrated-auth-db';
import { openTestAuthAdmin } from './open-test-auth-admin';

function setupTest() {
  const temporaryDirectory = createTempDir('atc-migrated-auth-');

  return { directory: temporaryDirectory.path };
}

test('it creates a database with the schema that an open of a new database migrates', async () => {
  const ctx = setupTest();
  const copiedPath = join(ctx.directory, 'copied.db');
  const migratedPath = join(ctx.directory, 'migrated.db');

  await createMigratedAuthDB(copiedPath);
  await openTestAuthAdmin(migratedPath);

  const copied = new Database(copiedPath, { readonly: true });

  onTestFinished(() => {
    copied.close();
  });

  const migrated = new Database(migratedPath, { readonly: true });

  onTestFinished(() => {
    migrated.close();
  });

  const schemaQuery = 'SELECT type, name, sql FROM sqlite_master ORDER BY name';

  expect(copied.query(schemaQuery).all()).toStrictEqual(migrated.query(schemaQuery).all());
});

test('it creates a separate file for each call', async () => {
  const ctx = setupTest();
  const firstPath = join(ctx.directory, 'first.db');
  const secondPath = join(ctx.directory, 'second.db');

  await createMigratedAuthDB(firstPath);
  await createMigratedAuthDB(secondPath);

  const first = await openTestAuthAdmin(firstPath);

  await first.admin.clients.add('Claude', ['https://claude.ai/api/mcp/auth_callback']);

  const second = await openTestAuthAdmin(secondPath);
  const clients = await second.admin.clients.list();

  expect(clients).toStrictEqual([]);
});

test('it refuses to run outside a test home', async () => {
  const ctx = setupTest();

  updateEnv('ATC_TEST_HOME', undefined);

  await expect(createMigratedAuthDB(join(ctx.directory, 'auth.db'))).rejects.toThrowWithMessage(
    Error,
    'ATC_TEST_HOME is unset; run the tests through `bun run test`',
  );
});
