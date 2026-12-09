import { expect, test } from 'bun:test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createTempDir } from '@zgeoff/testing/fs';
import { readRootDirs } from './read-root-dirs';

function setupTest() {
  const temporaryDirectory = createTempDir('atc-roots-');

  return { directory: temporaryDirectory.path };
}

test('it lists each child directory of a plain root, sorted, with no worktrees', () => {
  const ctx = setupTest();

  mkdirSync(join(ctx.directory, 'zeta'));
  mkdirSync(join(ctx.directory, 'atc', '.worktrees', 'fix-picker'), { recursive: true });
  writeFileSync(join(ctx.directory, 'notes.txt'), '');

  expect(readRootDirs([ctx.directory])).toStrictEqual([
    join(ctx.directory, 'atc'),
    join(ctx.directory, 'zeta'),
  ]);
});

test('it lists the matches of a pattern with a literal dot segment, sorted', () => {
  const ctx = setupTest();

  mkdirSync(join(ctx.directory, 'b', '.worktrees', 'fix'), { recursive: true });
  mkdirSync(join(ctx.directory, 'a', '.worktrees', 'docs'), { recursive: true });

  expect(readRootDirs([join(ctx.directory, '*', '.worktrees', '*')])).toStrictEqual([
    join(ctx.directory, 'a', '.worktrees', 'docs'),
    join(ctx.directory, 'b', '.worktrees', 'fix'),
  ]);
});

test('it skips hidden directories at a wildcard segment of a pattern', () => {
  const ctx = setupTest();

  mkdirSync(join(ctx.directory, '.hidden', 'x'), { recursive: true });
  mkdirSync(join(ctx.directory, 'app', '.cache'), { recursive: true });
  mkdirSync(join(ctx.directory, 'app', 'src'), { recursive: true });

  expect(readRootDirs([join(ctx.directory, '*', '*')])).toStrictEqual([
    join(ctx.directory, 'app', 'src'),
  ]);
});

test('it lists no file that a pattern matches', () => {
  const ctx = setupTest();

  mkdirSync(join(ctx.directory, 'app', 'src'), { recursive: true });
  writeFileSync(join(ctx.directory, 'app', 'notes.txt'), '');

  expect(readRootDirs([join(ctx.directory, 'app', '*')])).toStrictEqual([
    join(ctx.directory, 'app', 'src'),
  ]);
});

test('it contributes nothing for a pattern that matches nothing', () => {
  const ctx = setupTest();

  expect(readRootDirs([join(ctx.directory, 'missing', '*')])).toStrictEqual([]);
});

test('it skips hidden directories under a root', () => {
  const ctx = setupTest();

  mkdirSync(join(ctx.directory, '.cache'));
  mkdirSync(join(ctx.directory, 'app'));

  expect(readRootDirs([ctx.directory])).toStrictEqual([join(ctx.directory, 'app')]);
});

test('it contributes nothing for a root that does not exist', () => {
  const ctx = setupTest();

  expect(readRootDirs([join(ctx.directory, 'missing')])).toStrictEqual([]);
});
