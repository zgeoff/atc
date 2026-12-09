import { expect, test } from 'bun:test';
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createTempDir } from '@zgeoff/testing/fs';
import { readRootDirs } from './read-root-dirs';

function setupTest() {
  const temporaryDirectory = createTempDir('atc-roots-');

  return { directory: temporaryDirectory.path };
}

test('it lists each child directory of a plain root, sorted, with no worktrees', async () => {
  const ctx = setupTest();

  mkdirSync(join(ctx.directory, 'zeta'));
  mkdirSync(join(ctx.directory, 'atc', '.worktrees', 'fix-picker'), { recursive: true });
  writeFileSync(join(ctx.directory, 'notes.txt'), '');

  const dirs = await readRootDirs([ctx.directory]);

  expect(dirs).toStrictEqual([join(ctx.directory, 'atc'), join(ctx.directory, 'zeta')]);
});

test('it lists the matches of a pattern with a literal dot segment, sorted', async () => {
  const ctx = setupTest();

  mkdirSync(join(ctx.directory, 'b', '.worktrees', 'fix'), { recursive: true });
  mkdirSync(join(ctx.directory, 'a', '.worktrees', 'docs'), { recursive: true });

  const dirs = await readRootDirs([join(ctx.directory, '*', '.worktrees', '*')]);

  expect(dirs).toStrictEqual([
    join(ctx.directory, 'a', '.worktrees', 'docs'),
    join(ctx.directory, 'b', '.worktrees', 'fix'),
  ]);
});

test('it skips hidden directories at a wildcard segment of a pattern', async () => {
  const ctx = setupTest();

  mkdirSync(join(ctx.directory, '.hidden', 'x'), { recursive: true });
  mkdirSync(join(ctx.directory, 'app', '.cache'), { recursive: true });
  mkdirSync(join(ctx.directory, 'app', 'src'), { recursive: true });

  const dirs = await readRootDirs([join(ctx.directory, '*', '*')]);

  expect(dirs).toStrictEqual([join(ctx.directory, 'app', 'src')]);
});

test('it lists no file that a pattern matches', async () => {
  const ctx = setupTest();

  mkdirSync(join(ctx.directory, 'app', 'src'), { recursive: true });
  writeFileSync(join(ctx.directory, 'app', 'notes.txt'), '');

  const dirs = await readRootDirs([join(ctx.directory, 'app', '*')]);

  expect(dirs).toStrictEqual([join(ctx.directory, 'app', 'src')]);
});

test('it contributes nothing for a pattern that matches nothing', async () => {
  const ctx = setupTest();

  const dirs = await readRootDirs([join(ctx.directory, 'missing', '*')]);

  expect(dirs).toStrictEqual([]);
});

test('it skips hidden directories under a root', async () => {
  const ctx = setupTest();

  mkdirSync(join(ctx.directory, '.cache'));
  mkdirSync(join(ctx.directory, 'app'));

  const dirs = await readRootDirs([ctx.directory]);

  expect(dirs).toStrictEqual([join(ctx.directory, 'app')]);
});

test('it contributes nothing for a root that does not exist', async () => {
  const ctx = setupTest();

  const dirs = await readRootDirs([join(ctx.directory, 'missing')]);

  expect(dirs).toStrictEqual([]);
});

test('it lists the matches of a pattern whose brace group holds slashes', async () => {
  const ctx = setupTest();

  mkdirSync(join(ctx.directory, 'docs', 'guides', 'configuration'), { recursive: true });
  mkdirSync(join(ctx.directory, 'docs', 'architecture', 'daemon'), { recursive: true });
  mkdirSync(join(ctx.directory, 'docs', 'other'), { recursive: true });

  const dirs = await readRootDirs([
    join(ctx.directory, 'docs', '{guides/configuration,architecture/daemon}'),
  ]);

  expect(dirs).toStrictEqual([
    join(ctx.directory, 'docs', 'architecture', 'daemon'),
    join(ctx.directory, 'docs', 'guides', 'configuration'),
  ]);
});

test('it keeps the matches of other directories when one directory is unreadable', async () => {
  const ctx = setupTest();

  mkdirSync(join(ctx.directory, 'locked', 'share'), { recursive: true });
  mkdirSync(join(ctx.directory, 'open', 'share'), { recursive: true });
  chmodSync(join(ctx.directory, 'locked'), 0o000);

  try {
    const dirs = await readRootDirs([join(ctx.directory, '*', 's*')]);

    expect(dirs).toStrictEqual([join(ctx.directory, 'open', 'share')]);
  } finally {
    chmodSync(join(ctx.directory, 'locked'), 0o755);
  }
});

test('it lists a hidden directory that a pattern segment names with a leading dot', async () => {
  const ctx = setupTest();

  mkdirSync(join(ctx.directory, '.agents'));
  mkdirSync(join(ctx.directory, 'docs'));

  const dirs = await readRootDirs([join(ctx.directory, '.*')]);

  expect(dirs).toStrictEqual([join(ctx.directory, '.agents')]);
});

test('it lists the same relative path for a pattern as for a plain root', async () => {
  const ctx = setupTest();

  mkdirSync(join(ctx.directory, 'docs', 'guides'), { recursive: true });

  const previous = process.cwd();

  process.chdir(ctx.directory);

  try {
    const dirs = await readRootDirs(['docs', 'docs/guid*']);

    expect(dirs).toStrictEqual([join('docs', 'guides'), join('docs', 'guides')]);
  } finally {
    process.chdir(previous);
  }
});

test('it walks a globstar without entering hidden directories', async () => {
  const ctx = setupTest();

  mkdirSync(join(ctx.directory, 'a', 'b', 'wt'), { recursive: true });
  mkdirSync(join(ctx.directory, '.hidden', 'wt'), { recursive: true });

  const dirs = await readRootDirs([join(ctx.directory, '**', 'wt')]);

  expect(dirs).toStrictEqual([join(ctx.directory, 'a', 'b', 'wt')]);
});

test('it yields to the event loop while it scans a pattern', async () => {
  const ctx = setupTest();

  mkdirSync(join(ctx.directory, 'a', 'b', 'c', 'wt'), { recursive: true });

  const scan = readRootDirs([join(ctx.directory, '**', 'wt')]);

  const tick = new Promise<string>((resolve) => {
    setImmediate(() => {
      resolve('tick');
    });
  });

  const first = await Promise.race([scan.then(() => 'scan'), tick]);

  expect(first).toBe('tick');

  await scan;
});
