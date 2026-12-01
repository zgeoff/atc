import { expect, test } from 'bun:test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createTempDir } from '@zgeoff/testing/fs';
import { run } from '@zgeoff/testing/process';

function setupTest() {
  const temporaryDirectory = createTempDir('atc-with-e2e-paths-');

  mkdirSync(join(temporaryDirectory.path, 'packages', 'app', 'e2e'), { recursive: true });
  mkdirSync(join(temporaryDirectory.path, 'src'));

  for (const name of [
    'start-daemon-boot',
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
      '--timeout 15000 packages/app/e2e/start-daemon-boot.test.ts packages/app/e2e/start-gateway-serve.test.ts\n',
  });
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

test('it refuses --source-suites beside an e2e file', async () => {
  const ctx = setupTest();

  const result = await run(
    [
      'bash',
      join(import.meta.dir, 'with-e2e-paths.sh'),
      'echo',
      '--',
      '--source-suites',
      'packages/app/e2e/stop-tui-quit.test.ts',
    ],
    { cwd: ctx.directory },
  );

  expect({ exitCode: result.exitCode, stdout: result.stdout }).toStrictEqual({
    exitCode: 2,
    stdout: '',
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
      '-t attaches a client --reporter-outfile packages/app/e2e/results.xml --bail packages/app/e2e/start-daemon-boot.test.ts packages/app/e2e/start-gateway-serve.test.ts\n',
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
      stderr: `with-e2e-paths: ${argument} is not an e2e test file or a supported option; pass e2e test files or --source-suites and -t, --bail, --rerun-each, --only, --todo, --randomize, --seed, --parallel, --no-isolate, --reporter, or --reporter-outfile\n`,
    },
  );
});
