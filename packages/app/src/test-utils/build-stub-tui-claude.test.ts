import { expect, test } from 'bun:test';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { killProcessGroup } from '@atc/core/test-utils/kill-process-group';
import { readSourceEntry } from '@atc/core/test-utils/read-source-entry';
import { startOutputCapture } from '@atc/core/test-utils/start-output-capture';
import { writeStubProgram } from '@atc/core/test-utils/write-stub-program';
import { startStubReporterSocket } from '@atc/protocol/test-utils/start-stub-reporter-socket';
import { registerTestCleanup, updateEnv, waitFor } from '@zgeoff/testing';
import { createTempDir } from '@zgeoff/testing/fs';
import { spawn } from 'bun-pty';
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
    killProcessGroup(subprocess.pid);
  });

  const sessionStartLine = await waitFor(() => {
    expect(ctx.lines).toBeArrayOfSize(2);

    return ctx.lines[0] ?? '';
  });

  const sessionStart: unknown = JSON.parse(sessionStartLine);

  expect(sessionStart).toStrictEqual({
    atcId: 's-1',
    event: 'SessionStart',
    payload: {
      hook_event_name: 'SessionStart',
      session_id: 'fake-1',
      transcript_path: join(home, 'fake-transcript.jsonl'),
    },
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

test.each([
  ['SIGTERM', 'shared', 'fake-1'],
  ['SIGHUP', 'shared', 'fake-1'],
  ['SIGTERM', 'per-session', 'fake-s-1'],
  ['SIGHUP', 'per-session', 'fake-s-1'],
] as const)(
  'it reports SessionEnd with its session id and exits 0 on %s, when the ids are %s',
  async (signal, agentSessionIDs, sessionID) => {
    const ctx = setupTest(agentSessionIDs);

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

    const sessionEndLine = await waitFor(() => {
      expect(ctx.lines).toBeArrayOfSize(3);

      return ctx.lines[2] ?? '';
    });

    const exitCode = await subprocess.exited;

    const sessionEnd: unknown = JSON.parse(sessionEndLine);

    expect({ sessionEnd, exitCode }).toStrictEqual({
      sessionEnd: {
        atcId: 's-1',
        event: 'SessionEnd',
        payload: { hook_event_name: 'SessionEnd', session_id: sessionID, reason: 'other' },
      },
      exitCode: 0,
    });
  },
);

test('it reports SessionEnd over the socket when its group is hung up while the reporter runs', async () => {
  const ctx = setupTest();
  const holdPath = join(ctx.directory, 'report-hold');
  const heldPath = join(ctx.directory, 'report-held');
  const releasePath = join(ctx.directory, 'report-release');
  const entry = join(ctx.directory, 'held-report.ts');

  // The entry runs the real atc CLI, so the report goes over the real socket. Once the hold file
  // exists, each run notes that it started and waits for the release file first, so the hangup
  // lands while it runs. A reporter the hangup killed is started again, so each held run counts.
  writeFileSync(
    entry,
    [
      `import { appendFileSync, existsSync } from 'node:fs';`,
      `if (existsSync(${JSON.stringify(holdPath)})) {`,
      `  appendFileSync(${JSON.stringify(heldPath)}, 'held\\n');`,
      `  while (!existsSync(${JSON.stringify(releasePath)})) await Bun.sleep(10);`,
      `}`,
      `await import(${JSON.stringify(readSourceEntry('atc'))});`,
      '',
    ].join('\n'),
  );

  const readHeld = () => (existsSync(heldPath) ? readFileSync(heldPath, 'utf8') : '');

  const bin = writeStubProgram(
    ctx.directory,
    'held-end',
    buildStubTUIClaude(entry, 'shared', 0.01),
  );

  const subprocess = Bun.spawn([bin], {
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
    killProcessGroup(subprocess.pid);
  });

  await waitFor(() => {
    expect(ctx.lines).toBeArrayOfSize(2);
  });

  writeFileSync(holdPath, '');

  subprocess.kill('SIGTERM');

  await waitFor(() => {
    expect(readHeld()).toBe('held\n');
  });

  process.kill(-subprocess.pid, 'SIGHUP');

  writeFileSync(releasePath, '');

  const sessionEndLine = await waitFor(() => {
    expect(ctx.lines).toBeArrayOfSize(3);

    return ctx.lines[2] ?? '';
  });

  const exitCode = await subprocess.exited;

  const sessionEnd: unknown = JSON.parse(sessionEndLine);

  expect({ sessionEnd, heldReports: readHeld(), exitCode }).toStrictEqual({
    sessionEnd: {
      atcId: 's-1',
      event: 'SessionEnd',
      payload: { hook_event_name: 'SessionEnd', session_id: 'fake-1', reason: 'other' },
    },
    heldReports: 'held\n',
    exitCode: 0,
  });
});

test('it reports SessionEnd over the socket when bun-pty kills its terminal, as an eject does', async () => {
  const ctx = setupTest();

  const terminal = spawn(ctx.bin, [], {
    cols: 80,
    rows: 24,
    cwd: ctx.directory,
    env: {
      HOME: ctx.directory,
      PATH: '/usr/bin:/bin',
      ATC_SOCKET: join(ctx.directory, 'report.sock'),
      ATC_SESSION_ID: 's-1',
    },
  });

  // The kill reaps the terminal's leader, and the group's other processes end with it.
  registerTestCleanup(() => {
    killProcessGroup(terminal.pid);
  });

  await waitFor(() => {
    expect(ctx.lines).toBeArrayOfSize(2);
  });

  // The kill signals the stand-in and closes the terminal in one call, before the reporter starts,
  // so the hangup of a running reporter is the group test's case.
  terminal.kill();

  const sessionEndLine = await waitFor(() => {
    expect(ctx.lines).toBeArrayOfSize(3);

    return ctx.lines[2] ?? '';
  });

  const sessionEnd: unknown = JSON.parse(sessionEndLine);

  expect(sessionEnd).toStrictEqual({
    atcId: 's-1',
    event: 'SessionEnd',
    payload: { hook_event_name: 'SessionEnd', session_id: 'fake-1', reason: 'other' },
  });
});

test('it reports SessionEnd for the conversation it was asked to resume when it is killed while held', async () => {
  const ctx = setupTest();

  writeFileSync(join(ctx.directory, 'fake-claude-hold-resume'), '');

  const subprocess = Bun.spawn([ctx.bin, '--resume', 'fake-asked'], {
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
    expect(ctx.lines).toBeArrayOfSize(1);
  });

  const exitCode = await subprocess.exited;

  expect({ reports: ctx.lines.map((line): unknown => JSON.parse(line)), exitCode }).toStrictEqual({
    reports: [
      {
        atcId: 's-1',
        event: 'SessionEnd',
        payload: { hook_event_name: 'SessionEnd', session_id: 'fake-asked', reason: 'other' },
      },
    ],
    exitCode: 0,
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
