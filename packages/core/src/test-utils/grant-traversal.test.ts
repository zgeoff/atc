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
    readMode: (path: string) => statSync(path).mode & 0o777,
  };
}

test('it lets another user search every folder from the path up to the temp root', () => {
  const ctx = setupTest();
  const outer = join(ctx.directory, 'a');
  const nested = join(outer, 'b');

  mkdirSync(nested, { recursive: true });
  chmodSync(ctx.directory, 0o700);
  chmodSync(outer, 0o700);
  chmodSync(nested, 0o700);
  grantTraversal(nested, ctx.otherUser, ctx.directory);

  expect([ctx.readMode(ctx.directory), ctx.readMode(outer), ctx.readMode(nested)]).toStrictEqual([
    0o701, 0o701, 0o701,
  ]);
});

test('it puts each folder mode back when the returned function runs', () => {
  const ctx = setupTest();
  const outer = join(ctx.directory, 'a');
  const nested = join(outer, 'b');

  mkdirSync(nested, { recursive: true });
  chmodSync(ctx.directory, 0o700);
  chmodSync(outer, 0o700);
  chmodSync(nested, 0o750);

  const restore = grantTraversal(nested, ctx.otherUser, ctx.directory);

  restore();

  expect([ctx.readMode(ctx.directory), ctx.readMode(outer), ctx.readMode(nested)]).toStrictEqual([
    0o700, 0o700, 0o750,
  ]);
});

test('it throws and changes nothing when a folder above the temp root is closed to other users', () => {
  const ctx = setupTest();
  const closed = join(ctx.directory, 'closed');
  const root = join(closed, 'root');
  const nested = join(root, 'b');

  mkdirSync(nested, { recursive: true });
  chmodSync(closed, 0o700);
  chmodSync(root, 0o700);
  chmodSync(nested, 0o700);

  expect(() => grantTraversal(nested, ctx.otherUser, root)).toThrow(
    new RegExp(`${closed}.*test temp root must sit under a folder every user can search`, 'u'),
  );

  expect([ctx.readMode(closed), ctx.readMode(root), ctx.readMode(nested)]).toStrictEqual([
    0o700, 0o700, 0o700,
  ]);
});

test('it throws and changes nothing for a path outside the temp root', () => {
  const ctx = setupTest();
  const root = join(ctx.directory, 'root');
  const sibling = join(ctx.directory, 'sibling');

  mkdirSync(root);
  mkdirSync(sibling);
  chmodSync(sibling, 0o700);

  expect(() => grantTraversal(sibling, ctx.otherUser, root)).toThrow(/outside the test temp root/u);
  expect(ctx.readMode(sibling)).toBe(0o700);
});

test('it leaves the folders alone for the user that owns them', () => {
  const ctx = setupTest();

  chmodSync(ctx.directory, 0o700);
  grantTraversal(ctx.directory, ctx.owner, ctx.directory);

  expect(ctx.readMode(ctx.directory)).toBe(0o700);
});
