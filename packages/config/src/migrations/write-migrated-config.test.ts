import { expect, test } from 'bun:test';
import {
  chmodSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { basename, join } from 'node:path';
import { createTempDir } from '@zgeoff/testing/fs';
import invariant from 'tiny-invariant';
import { writeMigratedConfig } from './write-migrated-config';

function setupTest() {
  const temporaryDirectory = createTempDir('atc-write-migrated-');

  return {
    directory: temporaryDirectory.path,
    file: join(temporaryDirectory.path, 'config.json'),
  };
}

test('it writes the new form, keeps the old text beside it, and gives both the mode of the file', () => {
  const ctx = setupTest();

  writeFileSync(ctx.file, '{"claudeBin":"x"}');
  chmodSync(ctx.file, 0o600);

  const result = writeMigratedConfig(ctx.file, '{"claudeBin":"x"}', { agents: {} });

  invariant(result.kind === 'written', 'expected the file to be written');

  const backup = result.backup;

  expect(basename(backup)).toMatch(/^config\.json\.bak-[\da-f]{12}$/u);

  expect({
    files: readdirSync(ctx.directory).toSorted(),
    text: readFileSync(ctx.file, 'utf8'),
    backupText: readFileSync(backup, 'utf8'),
    modes: [ctx.file, backup].map((path) => statSync(path).mode & 0o777),
  }).toStrictEqual({
    files: ['config.json', basename(backup)],
    text: '{\n  "agents": {}\n}\n',
    backupText: '{"claudeBin":"x"}',
    modes: [0o600, 0o600],
  });
});

test('it adds no second backup when the same old file comes back', () => {
  const ctx = setupTest();

  writeFileSync(ctx.file, 'old');
  writeMigratedConfig(ctx.file, 'old', { agents: {} });
  writeFileSync(ctx.file, 'old');

  const result = writeMigratedConfig(ctx.file, 'old', { agents: {} });

  expect({
    result,
    count: readdirSync(ctx.directory).length,
    text: readFileSync(ctx.file, 'utf8'),
  }).toStrictEqual({ result: { kind: 'rewritten' }, count: 2, text: '{\n  "agents": {}\n}\n' });
});

test('it leaves a file that changed after it was read', () => {
  const ctx = setupTest();

  writeFileSync(ctx.file, 'edited');

  const result = writeMigratedConfig(ctx.file, 'old', { agents: {} });

  expect({ result, text: readFileSync(ctx.file, 'utf8') }).toStrictEqual({
    result: { kind: 'superseded' },
    text: 'edited',
  });
});

test('it reports the write when another atc finished it first', () => {
  const ctx = setupTest();

  writeFileSync(ctx.file, '{\n  "agents": {}\n}\n');

  expect(writeMigratedConfig(ctx.file, 'old', { agents: {} }).kind).toBe('written');
});

test('it leaves the file alone when something else holds the name of the backup', () => {
  const ctx = setupTest();

  writeFileSync(ctx.file, 'old');

  const first = writeMigratedConfig(ctx.file, 'old', { agents: {} });

  invariant(first.kind === 'written', 'expected the file to be written');
  writeFileSync(first.backup, 'edited');
  writeFileSync(ctx.file, 'old');

  const result = writeMigratedConfig(ctx.file, 'old', { agents: {} });

  expect({ result, text: readFileSync(ctx.file, 'utf8') }).toStrictEqual({
    result: { kind: 'failed', cause: `${first.backup} holds something else` },
    text: 'old',
  });
});

test('it leaves a read-only file alone in a folder it could write', () => {
  const ctx = setupTest();

  writeFileSync(ctx.file, 'old');
  chmodSync(ctx.file, 0o444);

  const result = writeMigratedConfig(ctx.file, 'old', { agents: {} });

  expect({
    result,
    files: readdirSync(ctx.directory),
    text: readFileSync(ctx.file, 'utf8'),
  }).toStrictEqual({
    result: { kind: 'failed', cause: 'the file is read-only' },
    files: ['config.json'],
    text: 'old',
  });
});

test('it leaves a file alone that another user owns', () => {
  const ctx = setupTest();

  writeFileSync(ctx.file, 'old');

  const otherUserID = statSync(ctx.file).uid + 1;
  const result = writeMigratedConfig(ctx.file, 'old', { agents: {} }, otherUserID);

  expect({
    result,
    files: readdirSync(ctx.directory),
    text: readFileSync(ctx.file, 'utf8'),
  }).toStrictEqual({
    result: { kind: 'failed', cause: 'another user owns the file' },
    files: ['config.json'],
    text: 'old',
  });
});

test('it writes the file a symlink names and keeps the link', () => {
  const ctx = setupTest();
  const real = join(ctx.directory, 'dotfiles', 'atc.json');

  mkdirSync(join(ctx.directory, 'dotfiles'));
  writeFileSync(real, 'old');
  symlinkSync(real, ctx.file);

  const result = writeMigratedConfig(ctx.file, 'old', { agents: {} });

  expect({
    kind: result.kind,
    link: readlinkSync(ctx.file),
    text: readFileSync(real, 'utf8'),
    beside: readdirSync(ctx.directory).toSorted(),
  }).toStrictEqual({
    kind: 'written',
    link: real,
    text: '{\n  "agents": {}\n}\n',
    beside: ['config.json', 'dotfiles'],
  });
});

test('it reports the error code when the file cannot be reached', () => {
  const ctx = setupTest();

  expect(writeMigratedConfig(ctx.file, 'old', {})).toStrictEqual({
    kind: 'failed',
    cause: 'ENOENT',
  });
});
