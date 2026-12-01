import { expect, test } from 'bun:test';
import { chmodSync, mkdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { createTempDir } from '@zgeoff/testing/fs';
import { grantTraversal } from './grant-traversal';

function setupTest() {
  const temporaryDirectory = createTempDir('atc-traversal-');
  const uid = process.getuid?.() ?? 0;

  return {
    directory: temporaryDirectory.path,
    owner: { uid, gid: 1 },
    otherUser: { uid: uid + 1, gid: 1 },
  };
}

test('it lets another user search every folder on the way to a path', () => {
  const ctx = setupTest();
  const outer = join(ctx.directory, 'a');
  const nested = join(outer, 'b');

  mkdirSync(nested, { recursive: true });
  chmodSync(outer, 0o700);
  chmodSync(nested, 0o700);
  grantTraversal(nested, ctx.otherUser);

  expect(statSync(outer).mode & 0o777).toBe(0o701);
  expect(statSync(nested).mode & 0o777).toBe(0o701);
});

test('it puts each folder mode back when the returned function runs', () => {
  const ctx = setupTest();
  const outer = join(ctx.directory, 'a');
  const nested = join(outer, 'b');

  mkdirSync(nested, { recursive: true });
  chmodSync(outer, 0o700);
  chmodSync(nested, 0o750);

  const restore = grantTraversal(nested, ctx.otherUser);

  restore();

  expect([statSync(outer).mode & 0o777, statSync(nested).mode & 0o777]).toStrictEqual([
    0o700, 0o750,
  ]);
});

test('it leaves the folders alone for the user that owns them', () => {
  const ctx = setupTest();

  chmodSync(ctx.directory, 0o700);
  grantTraversal(ctx.directory, ctx.owner);

  expect(statSync(ctx.directory).mode & 0o777).toBe(0o700);
});
