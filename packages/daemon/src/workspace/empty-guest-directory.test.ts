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

  await emptyGuestDirectory(ctx.provider, { host: 'h', directory: ctx.directory });

  expect(readdirSync(ctx.directory)).toStrictEqual([]);
});
