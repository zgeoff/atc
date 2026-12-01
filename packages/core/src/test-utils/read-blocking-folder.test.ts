import { expect, test } from 'bun:test';
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createTempDir } from '@zgeoff/testing/fs';
import { readBlockingFolder } from './read-blocking-folder';

function setupTest() {
  return { directory: createTempDir('atc-blocking-').path };
}

test('it returns null for a file that every folder above it lets other users reach', () => {
  const ctx = setupTest();
  const file = join(ctx.directory, 'tool');

  writeFileSync(file, 'x');
  chmodSync(file, 0o644);
  chmodSync(ctx.directory, 0o755);

  expect(readBlockingFolder(file)).toBeNull();
});

test('it returns the closed folder above the path', () => {
  const ctx = setupTest();
  const closed = join(ctx.directory, 'closed');
  const file = join(closed, 'tool');

  mkdirSync(closed);
  writeFileSync(file, 'x');
  chmodSync(file, 0o644);
  chmodSync(closed, 0o700);

  expect(readBlockingFolder(file)).toBe(closed);
});

test('it returns a file that other users cannot read', () => {
  const ctx = setupTest();
  const file = join(ctx.directory, 'tool');

  writeFileSync(file, 'x');
  chmodSync(file, 0o600);

  expect(readBlockingFolder(file)).toBe(file);
});
