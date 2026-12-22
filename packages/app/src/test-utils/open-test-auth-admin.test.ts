import { expect, test } from 'bun:test';
import { join } from 'node:path';
import type { PasskeyID } from '@atc/mcp';
import { toTagged } from '@zgeoff/std';
import { createTempDir } from '@zgeoff/testing/fs';
import { openTestAuthAdmin } from './open-test-auth-admin';

function setupTest() {
  const temporaryDirectory = createTempDir('atc-open-test-auth-admin-');

  return { dbPath: join(temporaryDirectory.path, 'state', 'mcp-auth.db') };
}

test('it seeds a passkey the admin lists', async () => {
  const ctx = setupTest();

  const opened = await openTestAuthAdmin(ctx.dbPath);

  opened.seedPasskey({
    id: 'cred-phone',
    createdAt: '2026-10-14T12:00:00.000Z',
    lastUsedAt: '2026-10-14T13:00:00.000Z',
  });

  await expect(opened.admin.passkeys.list()).resolves.toStrictEqual([
    {
      id: toTagged<PasskeyID>('cred-phone'),
      createdAt: '2026-10-14T12:00:00.000Z',
      lastUsedAt: '2026-10-14T13:00:00.000Z',
    },
  ]);
});

test('it counts the enrollment tokens the admin made', async () => {
  const ctx = setupTest();

  const opened = await openTestAuthAdmin(ctx.dbPath);

  await opened.admin.passkeys.createEnrollmentToken();

  expect(opened.countEnrollmentTokens()).toBe(1);
});

test('it keeps the rows of a database that already exists', async () => {
  const ctx = setupTest();

  const first = await openTestAuthAdmin(ctx.dbPath);

  await first.admin.clients.add('Claude', ['https://claude.ai/api/mcp/auth_callback']);

  const second = await openTestAuthAdmin(ctx.dbPath);

  await expect(second.admin.clients.list()).resolves.toStrictEqual([
    expect.objectContaining({ name: 'Claude' }),
  ]);
});

test('it opens the event tables on the same database', async () => {
  const ctx = setupTest();

  const opened = await openTestAuthAdmin(ctx.dbPath);

  await expect(
    opened.events.selectFrom('atc_event_subscription').selectAll().execute(),
  ).resolves.toStrictEqual([]);
});
