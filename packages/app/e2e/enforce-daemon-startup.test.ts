import { expect, test } from 'bun:test';
import { statSync } from 'node:fs';
import { join } from 'node:path';
import { LOCAL_TARGET, resolvePaths } from '@atc/config';
import { buildStubClock } from '@atc/core/test-utils/build-stub-clock';
import { resolveATCCommand } from '@atc/core/test-utils/resolve-atc-command';
import { buildStubTargets } from '@atc/daemon/test-utils/build-stub-targets';
import { startDaemonProcess } from '@atc/lifecycle/test-utils/start-daemon-process';
import { waitFor } from '@zgeoff/testing';
import { createTempDir } from '@zgeoff/testing/fs';

function setupTest() {
  const temporaryDirectory = createTempDir('atc-e2e-startup-');
  const home = temporaryDirectory.path;
  const paths = resolvePaths({ HOME: home, XDG_RUNTIME_DIR: home });
  const clock = buildStubClock(0);

  return {
    home,
    paths,
    stateDir: paths.stateDir,
    clock,
    atc: resolveATCCommand(),
    buildDaemonOptions: (name: string) => ({
      socketPath: join(home, `${name}.sock`),
      reporterSocketPath: join(home, `${name}-reporter.sock`),
      statusPath: join(home, `${name}-status.json`),
      dbPath: paths.dbFile,
      build: 'atc/test',
      targets: buildStubTargets([LOCAL_TARGET], { spawned: [] }),
      log: () => {},
      clock,
    }),
  };
}

test('it keeps the state directory and every daemon socket owner-only under a permissive umask without XDG_RUNTIME_DIR', async () => {
  const ctx = setupTest();

  const daemon = startDaemonProcess({
    command: ['/bin/sh', '-c', 'umask 000 && exec "$@"', 'sh', ...ctx.atc],
    home: ctx.home,
    env: { XDG_RUNTIME_DIR: undefined },
    freshState: true,
  });

  // The daemon writes its record once every socket is bound.
  await waitFor(() => statSync(daemon.paths.daemonRecordFile), { timeoutMs: 15_000 });

  const socketModes = [
    daemon.paths.daemonSocketPath,
    daemon.paths.socketPath,
    daemon.paths.eventsSocketPath,
  ].map((path) => statSync(path).mode & 0o777);

  expect(socketModes).toStrictEqual([0o600, 0o600, 0o600]);
  expect(statSync(daemon.paths.stateDir).mode & 0o777).toBe(0o700);
});
