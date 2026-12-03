import { expect, test } from 'bun:test';
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runLocalCommand } from '@atc/plugin-api/test-utils/run-local-command';
import { createTempDir } from '@zgeoff/testing/fs';
import { createLogHost } from './create-log-host';

function setupTest() {
  const temporaryDirectory = createTempDir('atc-log-host-');
  const home = join(temporaryDirectory.path, 'home');

  mkdirSync(join(home, 'projects', 'p1', 'notes'), { recursive: true });

  return {
    home,
    outside: temporaryDirectory.path,
    host: createLogHost({ runCommand: runLocalCommand }, 'local'),
  };
}

test('it lists the regular files below a folder with their sizes', async () => {
  const ctx = setupTest();

  writeFileSync(join(ctx.home, 'projects', 'p1', 's1.jsonl'), 'abc\n');
  writeFileSync(join(ctx.home, 'projects', 'p1', 'notes', 'n1.jsonl'), 'abcdef\n');

  const listed = await ctx.host.listFiles({ home: ctx.home, folder: 'projects' }, 3, '*.jsonl');

  expect(listed?.toSorted((left, right) => left.name.localeCompare(right.name))).toStrictEqual([
    { name: 'p1/notes/n1.jsonl', size: 7 },
    { name: 'p1/s1.jsonl', size: 4 },
  ]);
});

test('it lists no file that is a link', async () => {
  const ctx = setupTest();

  writeFileSync(join(ctx.outside, 'secret.jsonl'), 'secret\n');
  symlinkSync(join(ctx.outside, 'secret.jsonl'), join(ctx.home, 'projects', 'p1', 's1.jsonl'));

  const listed = await ctx.host.listFiles({ home: ctx.home, folder: 'projects' }, 3, '*.jsonl');

  expect(listed).toStrictEqual([]);
});

test('it lists nothing below a folder that is a link', async () => {
  const ctx = setupTest();

  mkdirSync(join(ctx.outside, 'elsewhere'));
  writeFileSync(join(ctx.outside, 'elsewhere', 's1.jsonl'), 'secret\n');
  symlinkSync(join(ctx.outside, 'elsewhere'), join(ctx.home, 'linked'));

  const listed = await ctx.host.listFiles({ home: ctx.home, folder: 'linked' }, 3, '*.jsonl');

  expect(listed).toBeNull();
});

test('it lists a home that is itself a link', async () => {
  const ctx = setupTest();

  writeFileSync(join(ctx.home, 'projects', 'p1', 's1.jsonl'), 'abc\n');
  symlinkSync(ctx.home, join(ctx.outside, 'home-link'));

  const listed = await ctx.host.listFiles(
    { home: join(ctx.outside, 'home-link'), folder: 'projects' },
    3,
    '*.jsonl',
  );

  expect(listed).toStrictEqual([{ name: 'p1/s1.jsonl', size: 4 }]);
});

test('it reads a window of a file below a folder', async () => {
  const ctx = setupTest();

  writeFileSync(join(ctx.home, 'projects', 'p1', 'notes', 'n1.jsonl'), 'first turn\nsecond turn\n');

  const window = await ctx.host.readWindow(
    { home: ctx.home, folder: 'projects/p1' },
    'notes/n1.jsonl',
    11,
    6,
  );

  expect(window).toStrictEqual({ size: 23, bytes: Buffer.from('second') });
});

test('it reads nothing of a file that is a link', async () => {
  const ctx = setupTest();

  writeFileSync(join(ctx.outside, 'secret.jsonl'), 'secret\n');
  symlinkSync(join(ctx.outside, 'secret.jsonl'), join(ctx.home, 'projects', 'p1', 's1.jsonl'));

  const window = await ctx.host.readWindow(
    { home: ctx.home, folder: 'projects/p1' },
    's1.jsonl',
    0,
    100,
  );

  expect(window).toBeNull();
});

test('it reads nothing through a folder that is a link', async () => {
  const ctx = setupTest();

  mkdirSync(join(ctx.outside, 'elsewhere'));
  writeFileSync(join(ctx.outside, 'elsewhere', 'n1.jsonl'), 'secret\n');
  symlinkSync(join(ctx.outside, 'elsewhere'), join(ctx.home, 'projects', 'p1', 'linked'));

  const window = await ctx.host.readWindow(
    { home: ctx.home, folder: 'projects/p1' },
    'linked/n1.jsonl',
    0,
    100,
  );

  expect(window).toBeNull();
});

test('it reads nothing of a file that is gone', async () => {
  const ctx = setupTest();

  const window = await ctx.host.readWindow(
    { home: ctx.home, folder: 'projects/p1' },
    'gone.jsonl',
    0,
    100,
  );

  expect(window).toBeNull();
});
