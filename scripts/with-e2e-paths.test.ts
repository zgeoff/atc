import { expect, test } from 'bun:test';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { updateEnv } from '@zgeoff/testing';
import { createTempDir } from '@zgeoff/testing/fs';
import { run } from '@zgeoff/testing/process';

function setupTest() {
  const temporaryDirectory = createTempDir('atc-with-e2e-paths-');

  updateEnv('ATC_E2E_PLATFORM', 'linux');
  mkdirSync(join(temporaryDirectory.path, 'packages', 'app', 'e2e'), { recursive: true });
  mkdirSync(join(temporaryDirectory.path, 'src'));

  for (const name of [
    'start-daemon-boot',
    'start-daemon-peer-linux',
    'start-daemon-peer-macos',
    'journey-docker-target',
    'start-gateway-serve',
    'stop-tui-quit',
    'cli-daemonize-flow',
    'cli-dockerfile-build',
    'cli-gatewayless-run',
  ]) {
    writeFileSync(join(temporaryDirectory.path, 'packages', 'app', 'e2e', `${name}.test.ts`), '');
  }

  writeFileSync(join(temporaryDirectory.path, 'src', 'a.test.ts'), '');

  return { directory: temporaryDirectory.path };
}

test('it runs the command on the binary smoke suites when no file follows', async () => {
  const ctx = setupTest();

  const result = await run(
    ['bash', join(import.meta.dir, 'with-e2e-paths.sh'), 'echo', '--timeout', '15000', '--'],
    { cwd: ctx.directory },
  );

  expect({ exitCode: result.exitCode, stdout: result.stdout }).toStrictEqual({
    exitCode: 0,
    stdout:
      '--timeout 15000 packages/app/e2e/start-daemon-boot.test.ts packages/app/e2e/start-daemon-peer-linux.test.ts packages/app/e2e/start-gateway-serve.test.ts\n',
  });
});

test('it says which suites the default list runs and which it leaves out for another OS', async () => {
  const ctx = setupTest();

  const result = await run(['bash', join(import.meta.dir, 'with-e2e-paths.sh'), 'echo', '--'], {
    cwd: ctx.directory,
  });

  expect({ exitCode: result.exitCode, stdout: result.stdout, stderr: result.stderr }).toStrictEqual(
    {
      exitCode: 0,
      stdout:
        'packages/app/e2e/start-daemon-boot.test.ts packages/app/e2e/start-daemon-peer-linux.test.ts packages/app/e2e/start-gateway-serve.test.ts\n',
      stderr:
        'with-e2e-paths: skipping packages/app/e2e/start-daemon-peer-macos.test.ts, which runs only on macOS\nwith-e2e-paths: no file given, running packages/app/e2e/start-daemon-boot.test.ts packages/app/e2e/start-daemon-peer-linux.test.ts packages/app/e2e/start-gateway-serve.test.ts\n',
    },
  );
});

test('it runs the command on the daemon suites for this OS with --daemon-suites', async () => {
  const ctx = setupTest();

  const result = await run(
    [
      'bash',
      join(import.meta.dir, 'with-e2e-paths.sh'),
      'echo',
      '--',
      '--daemon-suites',
      '--randomize',
    ],
    { cwd: ctx.directory },
  );

  expect({ exitCode: result.exitCode, stdout: result.stdout, stderr: result.stderr }).toStrictEqual(
    {
      exitCode: 0,
      stdout:
        '--randomize packages/app/e2e/start-daemon-boot.test.ts packages/app/e2e/start-daemon-peer-linux.test.ts\n',
      stderr:
        'with-e2e-paths: skipping packages/app/e2e/start-daemon-peer-macos.test.ts, which runs only on macOS\nwith-e2e-paths: running the daemon suites packages/app/e2e/start-daemon-boot.test.ts packages/app/e2e/start-daemon-peer-linux.test.ts\n',
    },
  );
});

test.each([
  [
    '--daemon-suites beside an e2e file',
    ['--daemon-suites', 'packages/app/e2e/stop-tui-quit.test.ts'],
    '--daemon-suites',
  ],
  [
    '--source-suites beside an e2e file',
    ['--source-suites', 'packages/app/e2e/stop-tui-quit.test.ts'],
    '--source-suites',
  ],
  [
    '--source-suites beside --daemon-suites',
    ['--source-suites', '--daemon-suites'],
    '--daemon-suites',
  ],
])('it refuses %s and runs nothing', async (_, args, mode) => {
  const ctx = setupTest();

  const result = await run(
    ['bash', join(import.meta.dir, 'with-e2e-paths.sh'), 'echo', '--', ...args],
    { cwd: ctx.directory },
  );

  expect({ exitCode: result.exitCode, stdout: result.stdout, stderr: result.stderr }).toStrictEqual(
    {
      exitCode: 2,
      stdout: '',
      stderr: `with-e2e-paths: ${mode} picks its own suites; pass it with no e2e file and no other suite mode\n`,
    },
  );
});

test('it refuses --daemon-suites when no daemon suite runs on this OS', async () => {
  const ctx = setupTest();

  for (const name of ['start-daemon-boot', 'start-daemon-peer-linux']) {
    rmSync(join(ctx.directory, 'packages', 'app', 'e2e', `${name}.test.ts`));
  }

  const result = await run(
    ['bash', join(import.meta.dir, 'with-e2e-paths.sh'), 'echo', '--', '--daemon-suites'],
    { cwd: ctx.directory },
  );

  expect({ exitCode: result.exitCode, stdout: result.stdout, stderr: result.stderr }).toStrictEqual(
    {
      exitCode: 2,
      stdout: '',
      stderr:
        'with-e2e-paths: skipping packages/app/e2e/start-daemon-peer-macos.test.ts, which runs only on macOS\nwith-e2e-paths: no daemon suite runs on this OS\n',
    },
  );
});

test('it refuses a --source-suites run that finds no source suite', async () => {
  const ctx = setupTest();

  for (const name of [
    'stop-tui-quit',
    'cli-daemonize-flow',
    'cli-dockerfile-build',
    'cli-gatewayless-run',
  ]) {
    rmSync(join(ctx.directory, 'packages', 'app', 'e2e', `${name}.test.ts`));
  }

  const result = await run(
    ['bash', join(import.meta.dir, 'with-e2e-paths.sh'), 'echo', '--', '--source-suites'],
    { cwd: ctx.directory },
  );

  expect({ exitCode: result.exitCode, stdout: result.stdout, stderr: result.stderr }).toStrictEqual(
    {
      exitCode: 2,
      stdout: '',
      stderr: 'with-e2e-paths: no source suite found\n',
    },
  );
});

test('it refuses a run with no file when no smoke suite runs on this OS', async () => {
  const ctx = setupTest();

  for (const name of ['start-daemon-boot', 'start-daemon-peer-linux', 'start-gateway-serve']) {
    rmSync(join(ctx.directory, 'packages', 'app', 'e2e', `${name}.test.ts`));
  }

  const result = await run(['bash', join(import.meta.dir, 'with-e2e-paths.sh'), 'echo', '--'], {
    cwd: ctx.directory,
  });

  expect({ exitCode: result.exitCode, stdout: result.stdout, stderr: result.stderr }).toStrictEqual(
    {
      exitCode: 2,
      stdout: '',
      stderr:
        'with-e2e-paths: skipping packages/app/e2e/start-daemon-peer-macos.test.ts, which runs only on macOS\nwith-e2e-paths: no suite runs on this OS\n',
    },
  );
});

test('it refuses a suite for another OS that follows and runs nothing', async () => {
  const ctx = setupTest();

  const result = await run(
    [
      'bash',
      join(import.meta.dir, 'with-e2e-paths.sh'),
      'echo',
      '--',
      'packages/app/e2e/start-daemon-peer-macos.test.ts',
    ],
    { cwd: ctx.directory },
  );

  expect({ exitCode: result.exitCode, stdout: result.stdout, stderr: result.stderr }).toStrictEqual(
    {
      exitCode: 2,
      stdout: '',
      stderr:
        'with-e2e-paths: packages/app/e2e/start-daemon-peer-macos.test.ts runs only on macOS\n',
    },
  );
});

test('it runs the command on every suite but the binary smoke suites with --source-suites', async () => {
  const ctx = setupTest();

  const result = await run(
    [
      'bash',
      join(import.meta.dir, 'with-e2e-paths.sh'),
      'echo',
      '--',
      '--source-suites',
      '--randomize',
    ],
    { cwd: ctx.directory },
  );

  expect({ exitCode: result.exitCode, stdout: result.stdout }).toStrictEqual({
    exitCode: 0,
    stdout:
      '--randomize packages/app/e2e/cli-daemonize-flow.test.ts packages/app/e2e/cli-dockerfile-build.test.ts packages/app/e2e/cli-gatewayless-run.test.ts packages/app/e2e/stop-tui-quit.test.ts\n',
  });
});

test('it runs the command on the e2e files that follow', async () => {
  const ctx = setupTest();

  const result = await run(
    [
      'bash',
      join(import.meta.dir, 'with-e2e-paths.sh'),
      'echo',
      '--',
      'packages/app/e2e/stop-tui-quit.test.ts',
    ],
    { cwd: ctx.directory },
  );

  expect({ exitCode: result.exitCode, stdout: result.stdout }).toStrictEqual({
    exitCode: 0,
    stdout: 'packages/app/e2e/stop-tui-quit.test.ts\n',
  });
});

test('it adds the binary smoke suites after options when no e2e file follows', async () => {
  const ctx = setupTest();

  const result = await run(
    [
      'bash',
      join(import.meta.dir, 'with-e2e-paths.sh'),
      'echo',
      '--',
      '-t',
      'attaches a client',
      '--reporter-outfile',
      'packages/app/e2e/results.xml',
      '--bail',
    ],
    { cwd: ctx.directory },
  );

  expect({ exitCode: result.exitCode, stdout: result.stdout }).toStrictEqual({
    exitCode: 0,
    stdout:
      '-t attaches a client --reporter-outfile packages/app/e2e/results.xml --bail packages/app/e2e/start-daemon-boot.test.ts packages/app/e2e/start-daemon-peer-linux.test.ts packages/app/e2e/start-gateway-serve.test.ts\n',
  });
});

test('it keeps options beside the e2e files that follow', async () => {
  const ctx = setupTest();

  const result = await run(
    [
      'bash',
      join(import.meta.dir, 'with-e2e-paths.sh'),
      'echo',
      '--',
      'packages/app/e2e/stop-tui-quit.test.ts',
      '--test-name-pattern=quits',
    ],
    { cwd: ctx.directory },
  );

  expect({ exitCode: result.exitCode, stdout: result.stdout }).toStrictEqual({
    exitCode: 0,
    stdout: '--test-name-pattern=quits packages/app/e2e/stop-tui-quit.test.ts\n',
  });
});

test('it keeps the order and worker options of the CI e2e run', async () => {
  const ctx = setupTest();

  const result = await run(
    [
      'bash',
      join(import.meta.dir, 'with-e2e-paths.sh'),
      'echo',
      '--',
      '--parallel=4',
      '--no-isolate',
      '--randomize',
      '--seed',
      '42',
      'packages/app/e2e/stop-tui-quit.test.ts',
    ],
    { cwd: ctx.directory },
  );

  expect({ exitCode: result.exitCode, stdout: result.stdout }).toStrictEqual({
    exitCode: 0,
    stdout:
      '--parallel=4 --no-isolate --randomize --seed 42 packages/app/e2e/stop-tui-quit.test.ts\n',
  });
});

test.each([
  ['an option it does not list', '--env-file'],
  ['a path filter', 'packages/app/e2e/daemon-'],
  ['a test file outside packages/app/e2e/', 'src/a.test.ts'],
  ['a path that climbs out of packages/app/e2e/', 'packages/app/e2e/../src/a.test.ts'],
])('it refuses %s and runs nothing', async (_label, argument) => {
  const ctx = setupTest();

  const result = await run(
    ['bash', join(import.meta.dir, 'with-e2e-paths.sh'), 'echo', '--', argument],
    { cwd: ctx.directory },
  );

  expect({ exitCode: result.exitCode, stdout: result.stdout, stderr: result.stderr }).toStrictEqual(
    {
      exitCode: 2,
      stdout: '',
      stderr: `with-e2e-paths: ${argument} is not an e2e test file or a supported option; pass e2e test files, --source-suites or --daemon-suites and -t, --bail, --rerun-each, --only, --todo, --randomize, --seed, --parallel, --no-isolate, --reporter, or --reporter-outfile\n`,
    },
  );
});
