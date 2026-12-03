import { expect, test } from 'bun:test';
import { join } from 'node:path';
import { LOCAL_TARGET, resolvePaths } from '@atc/config';
import { buildStubClock } from '@atc/core/test-utils/build-stub-clock';
import { getString } from '@atc/core/test-utils/get-string';
import { resolveATCCommand } from '@atc/core/test-utils/resolve-atc-command';
import { buildStubTargets } from '@atc/daemon/test-utils/build-stub-targets';
import { startDaemonProcess } from '@atc/lifecycle/test-utils/start-daemon-process';
import { createTempDir } from '@zgeoff/testing/fs';
import { runATC } from '../src/test-utils/run-atc';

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

test('it prints the running daemon id through atc daemon id', async () => {
  const ctx = setupTest();
  const daemon = startDaemonProcess({ command: ctx.atc, home: ctx.home });

  const client = await daemon.openClient();
  const hello = await client.sendHello('atc/test');
  const printed = await runATC({ command: ctx.atc, args: ['daemon', 'id'], home: ctx.home });

  expect(printed.stdout).toBe(`${getString(hello, 'daemonID')}\n`);
});

test('it exits nonzero from atc daemon id when no daemon answers', async () => {
  const ctx = setupTest();

  const printed = await runATC({ command: ctx.atc, args: ['daemon', 'id'], home: ctx.home });

  expect(printed.exitCode).toBe(1);
  expect(printed.stderr).toInclude('atc daemon id: no daemon at');
});
