import { expect, test } from 'bun:test';
import { closeSync, constants, openSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import { buildStubClock } from '@atc/core/test-utils/build-stub-clock';
import { updateEnv, waitFor } from '@zgeoff/testing';
import { createTempDir } from '@zgeoff/testing/fs';
import { startLocalProcess } from './start-local-process';

function setupTest() {
  const temporaryDirectory = createTempDir('atc-local-process-');

  return { directory: temporaryDirectory.path, clock: buildStubClock(0) };
}

test('it gives a process its stdin and reports each line of its stdout before its exit', async () => {
  const ctx = setupTest();
  const lines: string[] = [];

  const handle = startLocalProcess(
    {
      host: 's1',
      bin: 'bash',
      args: ['-c', 'while read -r line; do echo "got:$line"; done; echo done'],
      cwd: ctx.directory,
      env: { PATH: '/usr/bin:/bin' },
      withheldEnv: [],
      stdin: 'first\nsecond\n',
    },
    ctx.clock,
  );

  handle.onLine((line) => {
    lines.push(line);
  });

  const exit = await handle.exited;

  expect({ exit, lines }).toStrictEqual({
    exit: { exitCode: 0 },
    lines: ['got:first', 'got:second', 'done'],
  });
});

test('it keeps the lines a process wrote for a listener that comes after the exit', async () => {
  const ctx = setupTest();
  const lines: string[] = [];

  const handle = startLocalProcess(
    {
      host: 's1',
      bin: 'bash',
      args: ['-c', 'echo one; echo two'],
      cwd: ctx.directory,
      env: { PATH: '/usr/bin:/bin' },
      withheldEnv: [],
      stdin: '',
    },
    ctx.clock,
  );

  await handle.exited;

  handle.onLine((line) => {
    lines.push(line);
  });

  expect(lines).toStrictEqual(['one', 'two']);
});

test('it joins a line the process wrote in two pieces, and reports a last line with no newline', async () => {
  const ctx = setupTest();
  const lines: string[] = [];

  const handle = startLocalProcess(
    {
      host: 's1',
      bin: 'bash',
      args: ['-c', String.raw`mkfifo gate; printf 'ab'; read -r _ < gate; printf 'c\nd'`],
      cwd: ctx.directory,
      env: { PATH: '/usr/bin:/bin' },
      withheldEnv: [],
      stdin: '',
    },
    ctx.clock,
  );

  handle.onLine((line) => {
    lines.push(line);
  });

  // A nonblocking open of a fifo for writing fails until a reader holds it open, so this waits
  // until the process has written 'ab' and blocks on the gate.
  const gate = await waitFor(() =>
    openSync(join(ctx.directory, 'gate'), constants.O_WRONLY | constants.O_NONBLOCK),
  );

  writeSync(gate, 'go\n');
  closeSync(gate);

  await handle.exited;

  expect(lines).toStrictEqual(['abc', 'd']);
});

test("it reports the exit of a process whose leftover child still holds its output open, once the clock passes the drain's 1 s", async () => {
  const ctx = setupTest();
  const lines: string[] = [];

  const handle = startLocalProcess(
    {
      host: 's1',
      bin: 'bash',
      args: ['-c', 'echo first; sleep 10 & exit 0'],
      cwd: ctx.directory,
      env: { PATH: '/usr/bin:/bin' },
      withheldEnv: [],
      stdin: '',
    },
    ctx.clock,
  );

  handle.onLine((line) => {
    lines.push(line);
  });

  await waitFor(() => {
    expect(ctx.clock.collectPending()).toStrictEqual([1000]);
  });

  ctx.clock.advance(1000);

  const exit = await handle.exited;

  expect({ exit, lines }).toStrictEqual({ exit: { exitCode: 0 }, lines: ['first'] });
});

test('it reports no exit code for a process it killed', async () => {
  const ctx = setupTest();

  const handle = startLocalProcess(
    {
      host: 's1',
      bin: 'bash',
      args: ['-c', 'sleep 30'],
      cwd: ctx.directory,
      env: { PATH: '/usr/bin:/bin' },
      withheldEnv: [],
      stdin: '',
    },
    ctx.clock,
  );

  handle.kill();

  const exit = await handle.exited;

  expect(exit).toStrictEqual({ exitCode: null });
});

test('it reports the exit code of a process that failed', async () => {
  const ctx = setupTest();

  const handle = startLocalProcess(
    {
      host: 's1',
      bin: 'bash',
      args: ['-c', 'exit 3'],
      cwd: ctx.directory,
      env: { PATH: '/usr/bin:/bin' },
      withheldEnv: [],
      stdin: '',
    },
    ctx.clock,
  );

  const exit = await handle.exited;

  expect(exit).toStrictEqual({ exitCode: 3 });
});

test('it starts a process without a variable the spec withholds', async () => {
  const ctx = setupTest();
  const lines: string[] = [];

  updateEnv('ATC_TEST_WORKSPACE_CRED', 'fixture-not-a-secret');

  const handle = startLocalProcess(
    {
      host: 's1',
      bin: 'bash',
      args: ['-c', 'echo "cred:$(printenv ATC_TEST_WORKSPACE_CRED || echo none)"'],
      cwd: ctx.directory,
      env: { PATH: '/usr/bin:/bin' },
      withheldEnv: ['ATC_TEST_WORKSPACE_CRED'],
      stdin: '',
    },
    ctx.clock,
  );

  handle.onLine((line) => {
    lines.push(line);
  });

  await handle.exited;

  expect(lines).toStrictEqual(['cred:none']);
});

test('it refuses a program the PATH of the spec does not hold', () => {
  const ctx = setupTest();

  expect(() =>
    startLocalProcess(
      {
        host: 's1',
        bin: 'atc-no-such-program',
        args: [],
        cwd: ctx.directory,
        env: { PATH: '/usr/bin:/bin' },
        withheldEnv: [],
        stdin: '',
      },
      ctx.clock,
    ),
  ).toThrowWithMessage(Error, /atc-no-such-program is not a program/u);
});
