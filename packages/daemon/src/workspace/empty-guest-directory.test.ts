import { expect, test } from 'bun:test';
import { mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runLocalCommand } from '@atc/plugin-api/test-utils/run-local-command';
import { createTempDir } from '@zgeoff/testing/fs';
import { buildStubMemoryProvider } from '../test-utils/build-stub-memory-provider';
import { emptyGuestDirectory } from './empty-guest-directory';

function setupTest() {
  const temporaryDirectory = createTempDir('atc-empty-guest-');
  const directory = join(temporaryDirectory.path, 'ws');

  mkdirSync(join(directory, '.git'), { recursive: true });
  writeFileSync(join(directory, '.git', 'config'), '');
  writeFileSync(join(directory, 'README.md'), 'hello\n');

  return {
    directory,
    provider: buildStubMemoryProvider({ kind: 'local-pty', runCommand: runLocalCommand }),
  };
}

test('it removes every entry of the directory and keeps the directory', async () => {
  const ctx = setupTest();

  const emptied = await emptyGuestDirectory(ctx.provider, { host: 'h', directory: ctx.directory });

  expect(emptied).toStrictEqual({ ok: true });
  expect(readdirSync(ctx.directory)).toStrictEqual([]);
});

test('it returns the reason when the command exits nonzero', async () => {
  const ctx = setupTest();

  const provider = buildStubMemoryProvider({
    kind: 'local-pty',
    runCommand: () => Promise.resolve({ exitCode: 1, stdout: '', stderr: 'permission denied\n' }),
  });

  const emptied = await emptyGuestDirectory(provider, { host: 'h', directory: ctx.directory });

  expect(emptied).toStrictEqual({ ok: false, reason: 'permission denied' });
});
