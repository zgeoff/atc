import { expect, test } from 'bun:test';
import { join } from 'node:path';
import { createTempDir } from '@zgeoff/testing/fs';
import { readPidFilePID } from './read-pid-file-pid';
import { writePidFile } from './write-pid-file';

function setupTest() {
  const temporaryDirectory = createTempDir('atc-write-pid-file-');

  return { pidFile: join(temporaryDirectory.path, 'daemon.pid') };
}

test('it writes the pid that the pid file reader reads back', () => {
  const ctx = setupTest();

  writePidFile(ctx.pidFile, 4242);

  expect(readPidFilePID(ctx.pidFile)).toBe(4242);
});

test('it replaces the pid of an earlier write', () => {
  const ctx = setupTest();

  writePidFile(ctx.pidFile, 4242);
  writePidFile(ctx.pidFile, 5151);

  expect(readPidFilePID(ctx.pidFile)).toBe(5151);
});
