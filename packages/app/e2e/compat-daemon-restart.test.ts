import { expect, test } from 'bun:test';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { getString } from '@atc/core/test-utils/get-string';
import { resolveATCCommand } from '@atc/core/test-utils/resolve-atc-command';
import { createStubSystemd } from '@atc/execution-local/test-utils/create-stub-systemd';
import { createStubClaude } from '@atc/harness-claude/test-utils/create-stub-claude';
import { readDaemonRecord } from '@atc/lifecycle';
import { startDaemonProcess } from '@atc/lifecycle/test-utils/start-daemon-process';
import { registerTestCleanup, waitFor } from '@zgeoff/testing';
import { createTempDir } from '@zgeoff/testing/fs';
import invariant from 'tiny-invariant';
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

test('it replaces a daemon on another protocol version and prints its refusal', async () => {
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

  daemon.subprocess.kill();

  await daemon.subprocess.exited;

  rmSync(daemon.socketPath, { force: true });

  const legacy = Bun.spawn(
    [
      process.execPath,
      join(
        import.meta.dir,
        '..',
        '..',
        'lifecycle',
        'src',
        'test-utils',
        'run-stub-legacy-daemon.ts',
      ),
      daemon.socketPath,
      daemon.stateDir,
    ],
    {
      env: { ...process.env, HOME: ctx.home, XDG_RUNTIME_DIR: ctx.home, PATH: ctx.path },
      stdout: 'ignore',
      stderr: 'inherit',
    },
  );

  registerTestCleanup(() => {
    legacy.kill();
  });

  await waitFor(() => {
    expect(readDaemonRecord(daemon.paths.daemonRecordFile)?.pid).toBe(legacy.pid);
  });

  const restart = await runATC({
    command: ctx.atc,
    args: ['daemon', 'restart'],
    home: ctx.home,
    env: { PATH: ctx.path },
  });

  const replacement = await daemon.openClient();
  const hello = await replacement.sendHello('atc/test');

  const record = readDaemonRecord(daemon.paths.daemonRecordFile);

  invariant(record !== null, 'the state directory records no daemon');

  expect(restart.exitCode).toBe(0);
  expect(record.pid).not.toBe(legacy.pid);
  expect(getString(hello, 'daemon')).toStartWith('atc/');
  expect(restart.stdout).toInclude('refused this build');
  expect(restart.stdout).toInclude('daemon atc/legacy-build speaks v');
  expect(restart.stdout).toInclude('daemon build atc/legacy-build speaks protocol v');
});
