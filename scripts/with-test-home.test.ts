import { expect, onTestFinished, test } from 'bun:test';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { killProcessGroup } from '@atc/core/test-utils/kill-process-group';
import { waitFor } from '@zgeoff/testing';
import { createTempDir } from '@zgeoff/testing/fs';
import { run } from '@zgeoff/testing/process';

function setupTest() {
  const temporaryDirectory = createTempDir('atc-with-test-home-');

  return { directory: temporaryDirectory.path };
}

// The left process is found through /proc, which only Linux has.
test.skipIf(process.platform !== 'linux')(
  'it removes the home and kills the process that a killed run left on the next run',
  async () => {
    const ctx = setupTest();
    const script = join(import.meta.dir, 'with-test-home.sh');
    const env = { ...process.env, TMPDIR: ctx.directory };

    const killed = Bun.spawn(
      ['bash', script, 'sh', '-c', 'echo "$ATC_TEST_HOME $$"; exec sleep 30 > /dev/null'],
      { cwd: ctx.directory, env, stdout: 'pipe', detached: true },
    );

    onTestFinished(() => {
      killProcessGroup(killed.pid);
    });

    const line = await killed.stdout.getReader().read();

    const [root = '', left] = new TextDecoder().decode(line.value).trim().split(' ');

    const leftPID = Number(left);

    killed.kill('SIGKILL');

    await killed.exited;

    const next = await run(['bash', script, 'true'], { cwd: ctx.directory, env });

    expect(next.exitCode).toBe(0);
    expect(existsSync(root)).toBeFalse();

    await waitFor(() => {
      expect(() => process.kill(leftPID, 0)).toThrow();
    });
  },
);

// The left process is found through /proc, which only Linux has.
test.skipIf(process.platform !== 'linux')(
  'it kills the process a command left running and removes the home when the command exits',
  async () => {
    const ctx = setupTest();

    const result = await run(
      [
        'bash',
        join(import.meta.dir, 'with-test-home.sh'),
        'sh',
        '-c',
        'sleep 30 > /dev/null & echo "$ATC_TEST_HOME $PPID $!"',
      ],
      { cwd: ctx.directory, env: { ...process.env, TMPDIR: ctx.directory } },
    );

    const [root = '', group, left] = result.stdout.trim().split(' ');
    const leftPID = Number(left);

    onTestFinished(() => {
      killProcessGroup(Number(group));
    });

    expect(result.exitCode).toBe(0);
    expect(existsSync(root)).toBeFalse();

    await waitFor(() => {
      expect(() => process.kill(leftPID, 0)).toThrow();
    });
  },
);

test('it keeps a host XDG git config away from a command it runs', async () => {
  const ctx = setupTest();
  const host = join(ctx.directory, 'host-xdg');

  mkdirSync(join(host, 'git'), { recursive: true });
  writeFileSync(join(host, 'git', 'config'), '[atc]\n\tcanary = host\n');

  const read = await run(
    ['bash', join(import.meta.dir, 'with-test-home.sh'), 'git', 'config', '--get', 'atc.canary'],
    {
      cwd: ctx.directory,
      env: { ...process.env, XDG_CONFIG_HOME: host },
    },
  );

  expect({ exitCode: read.exitCode, stdout: read.stdout }).toStrictEqual({
    exitCode: 1,
    stdout: '',
  });
});

test("it points mise at the host's own XDG homes for a command it runs", async () => {
  const ctx = setupTest();

  const read = await run(
    [
      'bash',
      join(import.meta.dir, 'with-test-home.sh'),
      'sh',
      '-c',
      'echo "$MISE_CONFIG_DIR $MISE_DATA_DIR $MISE_STATE_DIR $MISE_CACHE_DIR"',
    ],
    {
      cwd: ctx.directory,
      env: {
        ...Object.fromEntries(
          Object.keys(process.env)
            .filter((name) => name.startsWith('MISE_'))
            .map((name) => [name, undefined]),
        ),
        XDG_CONFIG_HOME: join(ctx.directory, 'host-config'),
        XDG_DATA_HOME: join(ctx.directory, 'host-data'),
        XDG_STATE_HOME: join(ctx.directory, 'host-state'),
        XDG_CACHE_HOME: join(ctx.directory, 'host-cache'),
      },
    },
  );

  expect({ exitCode: read.exitCode, stdout: read.stdout }).toStrictEqual({
    exitCode: 0,
    stdout: `${join(ctx.directory, 'host-config', 'mise')} ${join(ctx.directory, 'host-data', 'mise')} ${join(ctx.directory, 'host-state', 'mise')} ${join(ctx.directory, 'host-cache', 'mise')}\n`,
  });
});

test('it runs in the home folder of the directory named by ATC_TEST_HOME_ROOT and leaves that directory', async () => {
  const ctx = setupTest();
  const root = join(ctx.directory, 'adopted');

  mkdirSync(root);

  const read = await run(
    [
      'bash',
      join(import.meta.dir, 'with-test-home.sh'),
      'sh',
      '-c',
      'echo "$HOME $ATC_TEST_HOME $ATC_TEST_HOME_ROOT"',
    ],
    { cwd: ctx.directory, env: { ...process.env, ATC_TEST_HOME_ROOT: root } },
  );

  expect({
    exitCode: read.exitCode,
    stdout: read.stdout,
    rootLeft: existsSync(root),
  }).toStrictEqual({
    exitCode: 0,
    stdout: `${join(root, 'home')} ${root} \n`,
    rootLeft: true,
  });
});
