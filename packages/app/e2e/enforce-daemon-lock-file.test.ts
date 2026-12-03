import { expect, test } from 'bun:test';
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { buildDaemonStatePaths, resolvePaths } from '@atc/config';
import { resolveATCCommand } from '@atc/core/test-utils/resolve-atc-command';
import { resolveUnprivilegedUser } from '@atc/core/test-utils/resolve-unprivileged-user';
import { startDaemonProcess } from '@atc/lifecycle/test-utils/start-daemon-process';
import { createTempDir } from '@zgeoff/testing/fs';

function setupTest() {
  const temporaryDirectory = createTempDir('atc-e2e-lock-file-');
  const home = temporaryDirectory.path;
  const paths = resolvePaths({ HOME: home, XDG_RUNTIME_DIR: home });
  const lockFile = buildDaemonStatePaths(paths.stateDir).lockFile;

  mkdirSync(paths.stateDir, { recursive: true, mode: 0o700 });
  writeFileSync(lockFile, '');

  // The daemon opens the lock file as the user that runs it, so the kernel decides the refusal.
  chmodSync(lockFile, 0o200);

  return { home, lockFile, atc: resolveATCCommand(), user: resolveUnprivilegedUser() };
}

test('it exits and names the lock file when it cannot open the lock file for reading and writing', async () => {
  const ctx = setupTest();
  const daemon = startDaemonProcess({ command: ctx.atc, home: ctx.home, user: ctx.user });

  const exitCode = await daemon.subprocess.exited;

  expect({ exitCode, stderr: daemon.readStderr() }).toStrictEqual({
    exitCode: 1,
    stderr: expect.stringContaining(`atc daemon: cannot open the lock file ${ctx.lockFile}`),
  });
});
