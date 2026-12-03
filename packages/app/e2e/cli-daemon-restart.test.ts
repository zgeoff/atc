import { expect, test } from 'bun:test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { resolveATCCommand } from '@atc/core/test-utils/resolve-atc-command';
import { createStubSystemd } from '@atc/execution-local/test-utils/create-stub-systemd';
import { createStubClaude } from '@atc/harness-claude/test-utils/create-stub-claude';
import { readDaemonRecord } from '@atc/lifecycle';
import { startDaemonProcess } from '@atc/lifecycle/test-utils/start-daemon-process';
import { createTempDir } from '@zgeoff/testing/fs';
import { createStubComposer } from '../src/test-utils/create-stub-composer';
import { runATC } from '../src/test-utils/run-atc';

function setupTest() {
  const temporaryDirectory = createTempDir('atc-e2e-restart-');
  const atc = resolveATCCommand();
  const fake = createStubSystemd(atc);
  const configDir = join(temporaryDirectory.path, '.config', 'atc');

  mkdirSync(configDir, { recursive: true });

  return {
    home: temporaryDirectory.path,
    atc,
    configPath: join(configDir, 'config.json'),
    claude: createStubClaude(temporaryDirectory.path, {
      atc,
      composer: createStubComposer(temporaryDirectory.path),
    }),
    fake,
    path: `${fake.binDir}:/usr/sbin:/usr/bin:/bin`,
  };
}

test('it prints the preflight and stops the daemon nowhere on a dry run', async () => {
  const ctx = setupTest();

  writeFileSync(
    ctx.configPath,
    JSON.stringify({
      agents: { claude: { bin: ctx.claude } },

      restoreFleetOnRestart: false,
    }),
  );

  const daemon = startDaemonProcess({
    command: ctx.atc,
    home: ctx.home,
    env: { PATH: ctx.path },
  });

  const client = await daemon.openClient();

  await client.sendHello('atc/test');

  const oldPID = daemon.subprocess.pid;

  const restart = await runATC({
    command: ctx.atc,
    args: ['daemon', 'restart', '--dry-run'],
    home: ctx.home,
    env: { PATH: ctx.path },
  });

  await client.sendRequest('session.list');

  expect(restart.exitCode).toBe(0);
  expect(restart.stdout).toInclude(`daemon: pid ${oldPID}`);
  expect(restart.stdout).toInclude('the interrupted turn does not continue');
  expect(readDaemonRecord(daemon.paths.daemonRecordFile)?.pid).toBe(oldPID);
  expect(Bun.peek.status(daemon.subprocess.exited)).toBe('pending');
});

test('it refuses a --listen without a token file before it stops the daemon', async () => {
  const ctx = setupTest();

  writeFileSync(
    ctx.configPath,
    JSON.stringify({
      agents: { claude: { bin: ctx.claude } },

      restoreFleetOnRestart: false,
    }),
  );

  const daemon = startDaemonProcess({
    command: ctx.atc,
    home: ctx.home,
    env: { PATH: ctx.path },
  });

  const client = await daemon.openClient();

  await client.sendHello('atc/test');

  const oldPID = daemon.subprocess.pid;

  const restart = await runATC({
    command: ctx.atc,
    args: ['daemon', 'restart', '--listen', '127.0.0.1:0'],
    home: ctx.home,
    env: { PATH: ctx.path },
  });

  await client.sendRequest('session.list');

  expect(restart.exitCode).toBe(1);

  expect(restart.stdout).toInclude(
    '--listen and --token-file go together; the daemon was left running',
  );

  expect(readDaemonRecord(daemon.paths.daemonRecordFile)?.pid).toBe(oldPID);
  expect(Bun.peek.status(daemon.subprocess.exited)).toBe('pending');
});
