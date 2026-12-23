import { expect, test } from 'bun:test';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { killProcessGroup } from '@atc/core/test-utils/kill-process-group';
import { readSourceEntry } from '@atc/core/test-utils/read-source-entry';
import { startOutputCapture } from '@atc/core/test-utils/start-output-capture';
import { writeStubProgram } from '@atc/core/test-utils/write-stub-program';
import { startStubReporterSocket } from '@atc/protocol/test-utils/start-stub-reporter-socket';
import { registerTestCleanup, updateEnv, waitFor } from '@zgeoff/testing';
import { createTempDir } from '@zgeoff/testing/fs';
import { buildStubTUIClaude } from './build-stub-tui-claude';

function setupTest(agentSessionIDs: 'shared' | 'per-session' = 'shared') {
  const temporaryDirectory = createTempDir('atc-stub-tui-claude-');
  const reporter = startStubReporterSocket(join(temporaryDirectory.path, 'report.sock'));

  const bin = writeStubProgram(
    temporaryDirectory.path,
    'claude',
    buildStubTUIClaude(readSourceEntry('atc'), agentSessionIDs, 0.01),
  );

  return { directory: temporaryDirectory.path, bin, lines: reporter.lines };
}

test('it keeps the read loop free of command substitution, so a SIGWINCH cannot break the paint trap', () => {
  const loop = /^\s*for [^\n]*; do\n(?:[^\n]*\n)*?\s*done$/mu.exec(
    buildStubTUIClaude(readSourceEntry('atc')),
  )?.[0];

  expect(loop).toInclude('read -t');
  expect(loop).not.toMatch(/\$\(|`/u);
});

test('it prints its marker with its arguments', async () => {
  const ctx = setupTest();

  const subprocess = Bun.spawn([ctx.bin, '--model', 'opus'], {
    env: {
      HOME: ctx.directory,
      PATH: '/usr/bin:/bin',
      ATC_SOCKET: join(ctx.directory, 'report.sock'),
      ATC_SESSION_ID: 's-1',
    },
    stdin: 'pipe',

    // A reporter the script started outlives the script and writes Bun's
    // cache back into the removed home, so each test kills the whole group.
    detached: true,
    stdout: 'pipe',
  });

  registerTestCleanup(() => {
    process.kill(-subprocess.pid, 'SIGKILL');
  });

  const output = startOutputCapture(subprocess.stdout);

  const printed = await waitFor(() => {
    expect(output.read()).toInclude('\n');

    return output.read();
  });

  expect(printed).toBe('FAKE_CLAUDE_UP args: --model opus\n');
});

test('it reports SessionStart and then a permission notification through the reporter', async () => {
  const ctx = setupTest();

  const subprocess = Bun.spawn([ctx.bin], {
    env: {
      HOME: ctx.directory,
      PATH: '/usr/bin:/bin',
      ATC_SOCKET: join(ctx.directory, 'report.sock'),
      ATC_SESSION_ID: 's-1',
    },
    stdin: 'pipe',
    detached: true,
    stdout: 'ignore',
  });

  registerTestCleanup(() => {
    process.kill(-subprocess.pid, 'SIGKILL');
  });

  await waitFor(() => {
    expect(ctx.lines).toBeArrayOfSize(2);
  });

  expect(ctx.lines.map((line): unknown => JSON.parse(line))).toStrictEqual([
    {
      atcId: 's-1',
      event: 'SessionStart',
      payload: {
        hook_event_name: 'SessionStart',
        session_id: 'fake-1',
        transcript_path: join(ctx.directory, 'fake-transcript.jsonl'),
      },
    },
    {
      atcId: 's-1',
      event: 'Notification',
      payload: {
        hook_event_name: 'Notification',
        session_id: 'fake-1',
        notification_type: 'permission_prompt',
        message: 'needs permission',
      },
    },
  ]);
});

test('it reports SessionStart from a home whose path holds a quote and a backslash', async () => {
  const ctx = setupTest();
  const home = join(ctx.directory, String.raw`a"b\c`);

  mkdirSync(home);

  const subprocess = Bun.spawn([ctx.bin], {
    env: {
      HOME: home,
      PATH: '/usr/bin:/bin',
      ATC_SOCKET: join(ctx.directory, 'report.sock'),
      ATC_SESSION_ID: 's-1',
    },
    stdin: 'pipe',
    detached: true,
    stdout: 'ignore',
  });

  registerTestCleanup(() => {
    process.kill(-subprocess.pid, 'SIGKILL');
  });

  const first = await waitFor(() => {
    expect(ctx.lines).toBeArrayOfSize(2);

    return ctx.lines[0] ?? '';
  });

  expect(JSON.parse(first)).toMatchObject({
    event: 'SessionStart',
    payload: { transcript_path: join(home, 'fake-transcript.jsonl') },
  });
});

test('it reports an agent session id of its own atc session, and writes its transcript, when the ids are per session', async () => {
  const ctx = setupTest('per-session');

  const subprocess = Bun.spawn([ctx.bin], {
    env: {
      HOME: ctx.directory,
      PATH: '/usr/bin:/bin',
      ATC_SOCKET: join(ctx.directory, 'report.sock'),
      ATC_SESSION_ID: 's-1',
    },
    stdin: 'pipe',
    detached: true,
    stdout: 'ignore',
  });

  registerTestCleanup(() => {
    process.kill(-subprocess.pid, 'SIGKILL');
  });

  await waitFor(() => {
    expect(ctx.lines).toBeArrayOfSize(2);
  });

  const transcript = join(ctx.directory, 'fake-transcript-fake-s-1.jsonl');

  expect(ctx.lines.map((line): unknown => JSON.parse(line))).toMatchObject([
    { payload: { session_id: 'fake-s-1', transcript_path: transcript } },
    { payload: { session_id: 'fake-s-1' } },
  ]);

  expect(existsSync(transcript)).toBe(true);
});

test('it reports the events file in place of the notification', async () => {
  const ctx = setupTest();

  writeFileSync(
    join(ctx.directory, 'fake-claude-events.jsonl'),
    `${JSON.stringify({ hook_event_name: 'Stop', session_id: 'fake-1' })}\n`,
  );

  const subprocess = Bun.spawn([ctx.bin], {
    env: {
      HOME: ctx.directory,
      PATH: '/usr/bin:/bin',
      ATC_SOCKET: join(ctx.directory, 'report.sock'),
      ATC_SESSION_ID: 's-1',
    },
    stdin: 'pipe',
    detached: true,
    stdout: 'ignore',
  });

  registerTestCleanup(() => {
    process.kill(-subprocess.pid, 'SIGKILL');
  });

  const second = await waitFor(() => {
    expect(ctx.lines).toBeArrayOfSize(2);

    return ctx.lines[1] ?? '';
  });

  expect(JSON.parse(second)).toStrictEqual({
    atcId: 's-1',
    event: 'Stop',
    payload: { hook_event_name: 'Stop', session_id: 'fake-1' },
  });
});

test.each(['SIGTERM', 'SIGHUP'] as const)(
  'it reports SessionEnd with its session id and exits when it gets %s',
  async (signal) => {
    const ctx = setupTest();

    const subprocess = Bun.spawn([ctx.bin], {
      env: {
        HOME: ctx.directory,
        PATH: '/usr/bin:/bin',
        ATC_SOCKET: join(ctx.directory, 'report.sock'),
        ATC_SESSION_ID: 's-1',
      },
      stdin: 'pipe',
      detached: true,
      stdout: 'ignore',
    });

    // The stand-in exits on the signal, so its group may be gone by cleanup.
    registerTestCleanup(() => {
      killProcessGroup(subprocess.pid);
    });

    await waitFor(() => {
      expect(ctx.lines).toBeArrayOfSize(2);
    });

    subprocess.kill(signal);

    const ended = await waitFor(() => {
      expect(ctx.lines).toBeArrayOfSize(3);

      return ctx.lines[2] ?? '';
    });

    expect(JSON.parse(ended)).toStrictEqual({
      atcId: 's-1',
      event: 'SessionEnd',
      payload: {
        hook_event_name: 'SessionEnd',
        session_id: 'fake-1',
        reason: 'other',
      },
    });

    const exitCode = await subprocess.exited;

    expect(exitCode).toBe(0);
  },
);

test('it reports SessionEnd when it is killed while a resumed run is held', async () => {
  const ctx = setupTest();

  writeFileSync(join(ctx.directory, 'fake-claude-hold-resume'), '');

  const subprocess = Bun.spawn([ctx.bin, '--resume', 'fake-1'], {
    env: {
      HOME: ctx.directory,
      PATH: '/usr/bin:/bin',
      ATC_SOCKET: join(ctx.directory, 'report.sock'),
      ATC_SESSION_ID: 's-1',
    },
    stdin: 'pipe',
    detached: true,
    stdout: 'ignore',
  });

  // The stand-in exits on the signal, so its group may be gone by cleanup.
  registerTestCleanup(() => {
    killProcessGroup(subprocess.pid);
  });

  await waitFor(() => {
    expect(join(ctx.directory, 'fake-claude-resume-held')).toSatisfy(existsSync);
  });

  subprocess.kill('SIGTERM');

  await waitFor(() => {
    expect(ctx.lines.map((line): unknown => JSON.parse(line))).toStrictEqual([
      {
        atcId: 's-1',
        event: 'SessionEnd',
        payload: { hook_event_name: 'SessionEnd', session_id: 'fake-1', reason: 'other' },
      },
    ]);
  });
});

test('it prints its marker again on SIGWINCH', async () => {
  const ctx = setupTest();

  const subprocess = Bun.spawn([ctx.bin, '--x'], {
    env: {
      HOME: ctx.directory,
      PATH: '/usr/bin:/bin',
      ATC_SOCKET: join(ctx.directory, 'report.sock'),
      ATC_SESSION_ID: 's-1',
    },
    stdin: 'pipe',
    detached: true,
    stdout: 'pipe',
  });

  registerTestCleanup(() => {
    process.kill(-subprocess.pid, 'SIGKILL');
  });

  const output = startOutputCapture(subprocess.stdout);

  await waitFor(() => {
    expect(ctx.lines).toBeArrayOfSize(2);
  });

  subprocess.kill('SIGWINCH');

  await waitFor(() => {
    expect(output.read()).toBe('FAKE_CLAUDE_UP args: --x\nFAKE_CLAUDE_UP args: --x\n');
  });
});

test('it echoes each line it reads', async () => {
  const ctx = setupTest();

  const subprocess = Bun.spawn([ctx.bin], {
    env: {
      HOME: ctx.directory,
      PATH: '/usr/bin:/bin',
      ATC_SOCKET: join(ctx.directory, 'report.sock'),
      ATC_SESSION_ID: 's-1',
    },
    stdin: 'pipe',
    detached: true,
    stdout: 'pipe',
  });

  registerTestCleanup(() => {
    process.kill(-subprocess.pid, 'SIGKILL');
  });

  const output = startOutputCapture(subprocess.stdout);

  await subprocess.stdin.write('ping\n');
  await subprocess.stdin.flush();

  const printed = await waitFor(() => {
    expect(output.read()).toInclude('GOT:ping\n');

    return output.read();
  });

  expect(printed).toBe('FAKE_CLAUDE_UP args: \nGOT:ping\n');
});

test('it holds a resumed run until the hold file goes, printing nothing before', async () => {
  const ctx = setupTest();

  writeFileSync(join(ctx.directory, 'fake-claude-hold-resume'), '');

  const subprocess = Bun.spawn([ctx.bin, '--resume', 'fake-1'], {
    env: {
      HOME: ctx.directory,
      PATH: '/usr/bin:/bin',
      ATC_SOCKET: join(ctx.directory, 'report.sock'),
      ATC_SESSION_ID: 's-1',
    },
    stdin: 'pipe',
    detached: true,
    stdout: 'pipe',
  });

  registerTestCleanup(() => {
    process.kill(-subprocess.pid, 'SIGKILL');
  });

  const output = startOutputCapture(subprocess.stdout);

  await waitFor(() => {
    expect(join(ctx.directory, 'fake-claude-resume-held')).toSatisfy(existsSync);
  });

  const printedWhileHeld = output.read();

  rmSync(join(ctx.directory, 'fake-claude-hold-resume'));

  const printedAfter = await waitFor(() => {
    expect(output.read()).toInclude('\n');

    return output.read();
  });

  expect(printedWhileHeld).toBe('');
  expect(printedAfter).toBe('FAKE_CLAUDE_UP args: --resume fake-1\n');
});

test('it reports through the CLI entry it is given, with none in the environment', async () => {
  const ctx = setupTest();
  const entry = readSourceEntry('atc');

  updateEnv('ATC_CLI_ENTRY', undefined);

  const bin = writeStubProgram(
    ctx.directory,
    'given-entry',
    buildStubTUIClaude(entry, 'shared', 0.01),
  );

  const subprocess = Bun.spawn([bin], {
    env: {
      HOME: ctx.directory,
      PATH: '/usr/bin:/bin',
      ATC_SOCKET: join(ctx.directory, 'report.sock'),
      ATC_SESSION_ID: 's-given',
    },
    stdin: 'pipe',
    detached: true,
    stdout: 'ignore',
  });

  registerTestCleanup(() => {
    process.kill(-subprocess.pid, 'SIGKILL');
  });

  await waitFor(() => {
    expect(ctx.lines.map((line): unknown => JSON.parse(line))).toPartiallyContain({
      atcId: 's-given',
      event: 'SessionStart',
    });
  });
});

test('it runs the message tap for its session when the tap file exists', async () => {
  const ctx = setupTest();
  const calls = join(ctx.directory, 'calls.txt');
  const entry = join(ctx.directory, 'record-args.ts');

  writeFileSync(
    entry,
    `import { appendFileSync } from 'node:fs';\nappendFileSync(${JSON.stringify(calls)}, process.argv.slice(2).join(' ') + '\\n');\n`,
  );

  writeFileSync(join(ctx.directory, 'fake-claude-tap'), '');

  const bin = writeStubProgram(ctx.directory, 'tapped', buildStubTUIClaude(entry, 'shared', 0.01));

  const subprocess = Bun.spawn([bin], {
    env: { HOME: ctx.directory, PATH: '/usr/bin:/bin', ATC_SESSION_ID: 's-tap' },
    stdin: 'pipe',
    detached: true,
    stdout: 'ignore',
  });

  registerTestCleanup(() => {
    process.kill(-subprocess.pid, 'SIGKILL');
  });

  await waitFor(async () => {
    const called = await Bun.file(calls).text();

    expect(called).toInclude('tap --session s-tap\n');
  });
});

test('it runs no message tap without the tap file', async () => {
  const ctx = setupTest();
  const calls = join(ctx.directory, 'calls.txt');
  const entry = join(ctx.directory, 'record-args.ts');

  writeFileSync(
    entry,
    `import { appendFileSync } from 'node:fs';\nappendFileSync(${JSON.stringify(calls)}, process.argv.slice(2).join(' ') + '\\n');\n`,
  );

  const bin = writeStubProgram(ctx.directory, 'untapped', buildStubTUIClaude(entry));

  const subprocess = Bun.spawn([bin], {
    env: { HOME: ctx.directory, PATH: '/usr/bin:/bin', ATC_SESSION_ID: 's-tap' },
    stdin: 'pipe',
    detached: true,
    stdout: 'ignore',
  });

  registerTestCleanup(() => {
    process.kill(-subprocess.pid, 'SIGKILL');
  });

  // The notification is the stand-in's last report, so every earlier call has run once it lands.
  await waitFor(async () => {
    const called = await Bun.file(calls).text();

    expect(called).toBe('hook-report\nhook-report\n');
  });
});

test('it hands a run with -p first to the headless command, with its arguments', async () => {
  const ctx = setupTest();
  const calls = join(ctx.directory, 'calls.txt');
  const entry = join(ctx.directory, 'record-args.ts');

  writeFileSync(
    entry,
    `import { writeFileSync } from 'node:fs';\nwriteFileSync(${JSON.stringify(calls)}, JSON.stringify(process.argv.slice(2)));\n`,
  );

  const bin = writeStubProgram(
    ctx.directory,
    'headless',
    buildStubTUIClaude(readSourceEntry('atc'), 'per-session', 0.01, {
      headless: [process.execPath, entry, "it's given"],
    }),
  );

  const subprocess = Bun.spawn([bin, '-p', '--output-format', 'stream-json'], {
    env: { HOME: ctx.directory, PATH: '/usr/bin:/bin', ATC_SESSION_ID: 's-headless' },
    stdin: 'ignore',
    stdout: 'ignore',
    detached: true,
  });

  // pkill finds no process once the whole group has exited, where a kill of the group throws ESRCH.
  registerTestCleanup(async () => {
    await Bun.spawn(['pkill', '-KILL', '-g', String(subprocess.pid)]).exited;
  });

  await subprocess.exited;

  const called: unknown = await Bun.file(calls).json();

  expect(called).toStrictEqual(["it's given", '-p', '--output-format', 'stream-json']);
});
