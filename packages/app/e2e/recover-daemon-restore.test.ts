import { expect, test } from 'bun:test';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { getRecord } from '@atc/core/test-utils/get-record';
import { getRecords } from '@atc/core/test-utils/get-records';
import { getString } from '@atc/core/test-utils/get-string';
import { KEYS } from '@atc/core/test-utils/keys';
import { resolveATCCommand } from '@atc/core/test-utils/resolve-atc-command';
import { createStubClaude } from '@atc/harness-claude/test-utils/create-stub-claude';
import { createStubGrok } from '@atc/harness-grok/test-utils/create-stub-grok';
import { readDaemonRecord } from '@atc/lifecycle';
import { startDaemonProcess } from '@atc/lifecycle/test-utils/start-daemon-process';
import { waitForEvent } from '@atc/protocol/test-utils/wait-for-event';
import { buildMockFleetEntry } from '@atc/store/test-utils/build-mock-fleet-entry';
import { openTestStateStore } from '@atc/store/test-utils/open-test-state-store';
import { toAgentSessionID, toSessionID } from '@atcx/contract';
import type { DaemonEvent } from '@atcx/contract';
import { CONTRACT_MAJOR } from '@atcx/contract/light';
import { registerTestCleanup, waitFor } from '@zgeoff/testing';
import { createTempDir } from '@zgeoff/testing/fs';
import invariant from 'tiny-invariant';
import { createStubComposer } from '../src/test-utils/create-stub-composer';

function setupTest() {
  const temporaryDirectory = createTempDir('atc-e2e-restore-');
  const atc = resolveATCCommand();
  const composer = createStubComposer(temporaryDirectory.path);
  const configDir = join(temporaryDirectory.path, '.config', 'atc');

  mkdirSync(configDir, { recursive: true });

  return {
    home: temporaryDirectory.path,
    atc,
    configPath: join(configDir, 'config.json'),
    claude: createStubClaude(temporaryDirectory.path, { atc, composer }),
    grok: createStubGrok(temporaryDirectory.path, { atc, composer }),
  };
}

test('it restores the fleet cold after a daemon crash', async () => {
  const ctx = setupTest();

  writeFileSync(
    ctx.configPath,
    JSON.stringify({
      agents: { claude: { bin: ctx.claude }, grok: { bin: ctx.grok } },

      restoreFleetOnRestart: false,
    }),
  );

  const daemon = startDaemonProcess({
    command: ctx.atc,
    home: ctx.home,

    // A boot wait far longer than any test, so a revive that boots shows
    // that the start or death of the one before it released the wait.
    env: { ATC_RESTORE_BOOT_TIMEOUT_MS: '60000' },
  });

  const client = await daemon.openClient();

  const events: DaemonEvent[] = [];

  client.onEvent = (event) => {
    events.push(event);
  };

  await client.sendHello('atc/test');
  await client.sendRequest('session.spawn', { cwd: ctx.home, cols: 80, rows: 24 });

  await waitForEvent(events, { ev: 'SessionState', session: { state: 'blocked' } });

  await daemon.restart('SIGKILL');

  const revived = await daemon.openClient();

  await revived.sendHello('atc/test');

  const restored = await revived.sendRequest('fleet.restore', { cols: 80, rows: 24 });
  const listed = await revived.sendRequest('session.list');

  expect(restored).toStrictEqual({ restored: 1 });
  expect(listed).toMatchObject({ sessions: [{ agentSessionID: 'fake-1', alive: true }] });
});

test('it starts a daemon on the state directory of one killed with SIGKILL', async () => {
  const ctx = setupTest();

  writeFileSync(
    ctx.configPath,
    JSON.stringify({
      agents: { claude: { bin: ctx.claude }, grok: { bin: ctx.grok } },

      restoreFleetOnRestart: false,
    }),
  );

  const daemon = startDaemonProcess({
    command: ctx.atc,
    home: ctx.home,

    // A boot wait far longer than any test, so a revive that boots shows
    // that the start or death of the one before it released the wait.
    env: { ATC_RESTORE_BOOT_TIMEOUT_MS: '60000' },
  });

  const client = await daemon.openClient();

  await client.sendHello('atc/test');
  await daemon.restart('SIGKILL');

  const revived = await daemon.openClient();

  await revived.sendHello('atc/test');

  expect(Bun.peek.status(daemon.subprocess.exited)).toBe('pending');

  expect(readDaemonRecord(daemon.paths.daemonRecordFile)).toStrictEqual({
    pid: daemon.subprocess.pid,
    socketPath: daemon.socketPath,
    reporterSocketPath: daemon.reporterSocketPath,
    eventsSocketPath: daemon.paths.eventsSocketPath,
    listenPort: null,
    protocol: 16,
    major: CONTRACT_MAJOR,
  });
});

test('it restores a killed session as exited across a daemon restart', async () => {
  const ctx = setupTest();

  writeFileSync(
    ctx.configPath,
    JSON.stringify({
      agents: { claude: { bin: ctx.claude }, grok: { bin: ctx.grok } },

      restoreFleetOnRestart: false,
    }),
  );

  const daemon = startDaemonProcess({
    command: ctx.atc,
    home: ctx.home,

    // A boot wait far longer than any test, so a revive that boots shows
    // that the start or death of the one before it released the wait.
    env: { ATC_RESTORE_BOOT_TIMEOUT_MS: '60000' },
  });

  const client = await daemon.openClient();

  const events: DaemonEvent[] = [];

  client.onEvent = (event) => {
    events.push(event);
  };

  await client.sendHello('atc/test');

  const ok = await client.sendRequest('session.spawn', { cwd: ctx.home, cols: 80, rows: 24 });

  const id = getString(getRecord(ok, 'session'), 'id');

  await waitForEvent(events, { ev: 'SessionState', session: { state: 'blocked' } });

  await client.sendRequest('session.kill', { session: id });

  await waitForEvent(events, { ev: 'SessionState', session: { lastMsg: 'killed' } });

  await daemon.restart('SIGKILL');

  const revived = await daemon.openClient();

  await revived.sendHello('atc/test');

  const restored = await revived.sendRequest('fleet.restore', { cols: 80, rows: 24 });
  const listed = await revived.sendRequest('session.list');

  expect(restored).toStrictEqual({ restored: 1 });

  expect(listed).toMatchObject({
    sessions: [
      {
        agentSessionID: 'fake-1',
        state: 'exited',
        lastMsg: 'killed',
        alive: false,
        mode: 'headless',
      },
    ],
  });
});

test('it restores a stored exited row once and nothing on a second restore', async () => {
  const ctx = setupTest();

  writeFileSync(
    ctx.configPath,
    JSON.stringify({
      agents: { claude: { bin: ctx.claude }, grok: { bin: ctx.grok } },

      restoreFleetOnRestart: false,
    }),
  );

  const daemon = startDaemonProcess({
    command: ctx.atc,
    home: ctx.home,

    // A boot wait far longer than any test, so a revive that boots shows
    // that the start or death of the one before it released the wait.
    env: { ATC_RESTORE_BOOT_TIMEOUT_MS: '60000' },
  });

  const client = await daemon.openClient();

  await client.sendHello('atc/test');

  const seed = await openTestStateStore(daemon.paths.dbFile);

  registerTestCleanup(() => seed.stop());

  await seed.writeFleet([buildMockFleetEntry({ cwd: ctx.home, exited: true })]);
  await seed.stop();

  const first = await client.sendRequest('fleet.restore', { cols: 80, rows: 24 });
  const second = await client.sendRequest('fleet.restore', { cols: 80, rows: 24 });

  expect(first).toStrictEqual({ restored: 1 });
  expect(second).toStrictEqual({ restored: 0 });
});

test('it revives the fleet one boot at a time, gated on SessionStart', async () => {
  const ctx = setupTest();

  writeFileSync(
    ctx.configPath,
    JSON.stringify({
      agents: { claude: { bin: ctx.claude }, grok: { bin: ctx.grok } },

      restoreFleetOnRestart: false,
    }),
  );

  const daemon = startDaemonProcess({
    command: ctx.atc,
    home: ctx.home,

    // A boot wait far longer than any test, so a revive that boots shows the start or death of the one before it released the wait.
    env: { ATC_RESTORE_BOOT_TIMEOUT_MS: '60000' },
  });

  const client = await daemon.openClient();

  const events: DaemonEvent[] = [];

  client.onEvent = (event) => {
    events.push(event);
  };

  await client.sendHello('atc/test');

  writeFileSync(join(ctx.home, 'fake-claude-own-id'), '');
  writeFileSync(join(ctx.home, 'fake-claude-gate'), '');

  const seed = await openTestStateStore(daemon.paths.dbFile);

  registerTestCleanup(() => seed.stop());

  await seed.writeFleet(
    ['one', 'two', 'three'].map((name) =>
      buildMockFleetEntry({ sessionID: toSessionID(`s-${name}`), name, cwd: ctx.home }),
    ),
  );

  const restored = await client.sendRequest('fleet.restore', { cols: 80, rows: 24 });
  const immediate = await client.sendRequest('session.list');

  const booting = getRecords(immediate, 'sessions').find((session) => session['mode'] === 'pty');

  invariant(booting !== undefined, 'no restored session has a terminal');

  await client.sendRequest('session.input', { session: booting['id'], data: KEYS.enter });

  // The three boots run one after another, so the wait must last while each new event shows the next boot under way.
  await waitForEvent(
    events,
    { ev: 'SessionState', session: { id: 's-three', mode: 'pty', agentSessionID: 's-three' } },
    { progress: () => events.length },
  );

  const settled = await client.sendRequest('session.list');

  expect(restored).toStrictEqual({ restored: 3 });

  expect(getRecords(immediate, 'sessions')).toIncludeSameMembers([
    expect.objectContaining({ id: 's-one', mode: 'pty' }),
    expect.objectContaining({ id: 's-two', lastMsg: 'waiting to restore' }),
    expect.objectContaining({ id: 's-three', lastMsg: 'waiting to restore' }),
  ]);

  expect(
    getRecords(immediate, 'sessions').filter((session) => session['mode'] === 'pty'),
  ).toHaveLength(1);

  expect(getRecords(settled, 'sessions')).toHaveLength(3);

  expect(getRecords(settled, 'sessions')).toSatisfyAll(
    (session: Readonly<Record<string, unknown>>) => session['mode'] === 'pty',
  );
});

test('it moves on to the next revive when one dies before announcing itself', async () => {
  const ctx = setupTest();

  writeFileSync(
    ctx.configPath,
    JSON.stringify({
      agents: { claude: { bin: ctx.claude }, grok: { bin: ctx.grok } },

      restoreFleetOnRestart: false,
    }),
  );

  const daemon = startDaemonProcess({
    command: ctx.atc,
    home: ctx.home,

    // A boot wait far longer than any test, so a revive that boots shows
    // that the start or death of the one before it released the wait.
    env: { ATC_RESTORE_BOOT_TIMEOUT_MS: '60000' },
  });

  const client = await daemon.openClient();

  const events: DaemonEvent[] = [];

  client.onEvent = (event) => {
    events.push(event);
  };

  await client.sendHello('atc/test');

  writeFileSync(join(ctx.home, 'fake-claude-own-id'), '');
  writeFileSync(join(ctx.home, 'fake-claude-dies-agent-dying'), '');

  const seed = await openTestStateStore(daemon.paths.dbFile);

  registerTestCleanup(() => seed.stop());

  // A restore keeps the stored order for sessions with no recency, so the
  // dying revive boots first and the survivor waits behind it.
  await seed.writeFleet([
    buildMockFleetEntry({
      sessionID: toSessionID('s-dying'),
      agentSessionID: toAgentSessionID('agent-dying'),
      cwd: ctx.home,
    }),
    buildMockFleetEntry({ sessionID: toSessionID('s-survivor'), cwd: ctx.home }),
  ]);

  const restored = await client.sendRequest('fleet.restore', { cols: 80, rows: 24 });

  const died = await waitForEvent(events, {
    ev: 'SessionState',
    session: { id: 's-dying', alive: false },
  });

  const survivor = await waitForEvent(events, {
    ev: 'SessionState',
    session: { id: 's-survivor', mode: 'pty' },
  });

  expect(restored).toStrictEqual({ restored: 2 });
  expect(died).toMatchObject({ session: { state: 'exited', lastMsg: 'process exited' } });
  expect(events.indexOf(died)).toBeLessThan(events.indexOf(survivor));
  expect(survivor).toMatchObject({ session: { alive: true } });
});

test('it revives the fleet most recently active first', async () => {
  const ctx = setupTest();

  writeFileSync(
    ctx.configPath,
    JSON.stringify({
      agents: { claude: { bin: ctx.claude }, grok: { bin: ctx.grok } },

      restoreFleetOnRestart: false,
    }),
  );

  const daemon = startDaemonProcess({
    command: ctx.atc,
    home: ctx.home,

    // A boot wait far longer than any test, so a revive that boots shows
    // that the start or death of the one before it released the wait.
    env: { ATC_RESTORE_BOOT_TIMEOUT_MS: '60000' },
  });

  const client = await daemon.openClient();

  const events: DaemonEvent[] = [];

  client.onEvent = (event) => {
    events.push(event);
  };

  await client.sendHello('atc/test');

  writeFileSync(join(ctx.home, 'fake-claude-own-id'), '');

  const seed = await openTestStateStore(daemon.paths.dbFile);

  registerTestCleanup(() => seed.stop());

  await seed.writeFleet([
    buildMockFleetEntry({ name: 'one', cwd: ctx.home, agentSessionID: toAgentSessionID('fake-a') }),
    buildMockFleetEntry({ name: 'two', cwd: ctx.home, agentSessionID: toAgentSessionID('fake-b') }),
    buildMockFleetEntry({
      name: 'three',
      cwd: ctx.home,
      agentSessionID: toAgentSessionID('fake-c'),
    }),
  ]);

  await seed.recordEvent(
    { atcId: toSessionID('s1'), event: 'Stop', payload: { session_id: 'fake-a' } },
    null,
    Date.parse('2026-08-14T00:00:01.000Z'),
  );

  await seed.recordEvent(
    { atcId: toSessionID('s2'), event: 'Stop', payload: { session_id: 'fake-c' } },
    null,
    Date.parse('2026-08-14T00:00:03.000Z'),
  );

  await seed.recordEvent(
    { atcId: toSessionID('s3'), event: 'Stop', payload: { session_id: 'fake-b' } },
    null,
    Date.parse('2026-08-14T00:00:02.000Z'),
  );

  const restored = await client.sendRequest('fleet.restore', { cols: 80, rows: 24 });

  await waitForEvent(events, { ev: 'SessionAdded', session: { name: 'one' } });

  expect(restored).toStrictEqual({ restored: 3 });

  expect(events.filter((daemonEvent) => daemonEvent.ev === 'SessionAdded')).toMatchObject([
    { session: { name: 'three' } },
    { session: { name: 'two' } },
    { session: { name: 'one' } },
  ]);
});

test('it restores a grok session via grok --resume, not claude --resume', async () => {
  const ctx = setupTest();

  writeFileSync(
    ctx.configPath,
    JSON.stringify({
      agents: { claude: { bin: ctx.claude }, grok: { bin: ctx.grok } },

      restoreFleetOnRestart: false,
    }),
  );

  const daemon = startDaemonProcess({
    command: ctx.atc,
    home: ctx.home,

    // A boot wait far longer than any test, so a revive that boots shows
    // that the start or death of the one before it released the wait.
    env: { ATC_RESTORE_BOOT_TIMEOUT_MS: '60000' },
  });

  const client = await daemon.openClient();

  const events: DaemonEvent[] = [];

  client.onEvent = (event) => {
    events.push(event);
  };

  await client.sendHello('atc/test');

  await client.sendRequest('session.spawn', {
    cwd: ctx.home,
    agent: 'grok',
    cols: 80,
    rows: 24,
  });

  await waitForEvent(events, { ev: 'SessionState', session: { state: 'blocked' } });

  await daemon.restart('SIGKILL');

  const revived = await daemon.openClient();

  const replay: DaemonEvent[] = [];

  revived.onEvent = (event) => {
    replay.push(event);
  };

  await revived.sendHello('atc/test');

  const restored = await revived.sendRequest('fleet.restore', { cols: 80, rows: 24 });
  const listed = await revived.sendRequest('session.list');

  const [session] = getRecords(listed, 'sessions');

  invariant(session !== undefined, 'no restored grok session');

  await revived.sendRequest('session.attach', { session: session['id'], cols: 80, rows: 24 });

  const output = await waitForEvent(replay, {
    ev: 'SessionOutput',
    data: expect.stringContaining('FAKE_GROK_UP'),
  });

  expect(restored).toStrictEqual({ restored: 1 });

  expect(listed).toMatchObject({
    sessions: [{ agentSessionID: 'fake-grok-1', agent: 'grok', alive: true }],
  });

  invariant(output.ev === 'SessionOutput');

  expect(output.data).toInclude('--resume fake-grok-1');
  expect(output.data).not.toInclude('claude --resume');
  expect(output.data).not.toInclude('FAKE_CLAUDE_UP');
});

test('it keeps the spawn prompt and latest result across a daemon restart', async () => {
  const ctx = setupTest();

  writeFileSync(
    ctx.configPath,
    JSON.stringify({
      agents: { claude: { bin: ctx.claude }, grok: { bin: ctx.grok } },

      restoreFleetOnRestart: false,
    }),
  );

  const daemon = startDaemonProcess({
    command: ctx.atc,
    home: ctx.home,

    // A boot wait far longer than any test, so a revive that boots shows
    // that the start or death of the one before it released the wait.
    env: { ATC_RESTORE_BOOT_TIMEOUT_MS: '60000' },
  });

  const client = await daemon.openClient();

  const events: DaemonEvent[] = [];

  client.onEvent = (event) => {
    events.push(event);
  };

  await client.sendHello('atc/test');

  writeFileSync(
    join(ctx.home, 'fake-claude-events.jsonl'),
    `${JSON.stringify({
      hook_event_name: 'Stop',
      session_id: 'fake-1',
      last_assistant_message: 'All tests pass.',
    })}\n`,
  );

  const ok = await client.sendRequest('session.spawn', {
    cwd: ctx.home,
    prompt: 'fix the auth bug',
    cols: 80,
    rows: 24,
  });

  const id = getString(getRecord(ok, 'session'), 'id');

  await waitForEvent(events, { ev: 'SessionState', session: { state: 'done' } });

  await waitFor(async () => {
    const listed = await client.sendRequest('fleet.list');

    expect(listed).toMatchObject({
      fleet: [
        {
          prompt: 'fix the auth bug',
          result: 'All tests pass.',
          transcriptPath: join(ctx.home, 'fake-transcript.jsonl'),
        },
      ],
    });
  });

  await daemon.restart('SIGKILL');

  const revived = await daemon.openClient();

  await revived.sendHello('atc/test');
  await revived.sendRequest('fleet.restore', { cols: 80, rows: 24 });

  const record = await revived.sendRequest('session.get', { session: id });

  expect(record).toMatchObject({ prompt: 'fix the auth bug', result: 'All tests pass.' });
});

test("it revives a restored session with the spawn's model and effort", async () => {
  const ctx = setupTest();

  writeFileSync(
    ctx.configPath,
    JSON.stringify({
      agents: { claude: { bin: ctx.claude }, grok: { bin: ctx.grok } },

      restoreFleetOnRestart: false,
    }),
  );

  const daemon = startDaemonProcess({
    command: ctx.atc,
    home: ctx.home,

    // A boot wait far longer than any test, so a revive that boots shows
    // that the start or death of the one before it released the wait.
    env: { ATC_RESTORE_BOOT_TIMEOUT_MS: '60000' },
  });

  const client = await daemon.openClient();

  await client.sendHello('atc/test');

  const ok = await client.sendRequest('session.spawn', {
    cwd: ctx.home,
    model: 'opus[1m]',
    effort: 'xhigh',
    cols: 400,
    rows: 24,
  });

  const id = getString(getRecord(ok, 'session'), 'id');

  await waitFor(async () => {
    const listed = await client.sendRequest('fleet.list');

    expect(listed).toMatchObject({
      fleet: [{ agentSessionID: 'fake-1', model: 'opus[1m]', effort: 'xhigh' }],
    });
  });

  await daemon.restart('SIGKILL');

  const revived = await daemon.openClient();

  await revived.sendHello('atc/test');
  await revived.sendRequest('fleet.restore', { cols: 400, rows: 24 });

  const screen = await waitFor(async () => {
    const read = await revived.sendRequest('session.screen', { session: id });

    expect(read['text']).toInclude('FAKE_CLAUDE_TERM:');

    return read;
  });

  expect(screen['text']).toInclude('args: --model opus[1m] --effort xhigh --add-dir ');
  expect(screen['text']).toInclude('--resume fake-1');
});

test("it revives a restored session with the config's plugin folders and the spawn's own", async () => {
  const ctx = setupTest();

  mkdirSync(join(ctx.home, 'plugins', 'shared'), { recursive: true });
  mkdirSync(join(ctx.home, 'plugins', 'band'), { recursive: true });

  writeFileSync(
    ctx.configPath,
    JSON.stringify({
      agents: {
        claude: { bin: ctx.claude, pluginDirs: ['~/plugins/shared'] },
        grok: { bin: ctx.grok },
      },

      restoreFleetOnRestart: false,
    }),
  );

  const daemon = startDaemonProcess({
    command: ctx.atc,
    home: ctx.home,

    // A boot wait far longer than any test, so a revive that boots shows the wait was released by the start or death of the one before it.
    env: { ATC_RESTORE_BOOT_TIMEOUT_MS: '60000' },
  });

  const client = await daemon.openClient();

  await client.sendHello('atc/test');

  const ok = await client.sendRequest('session.spawn', {
    cwd: ctx.home,
    pluginDirs: ['~/plugins/band'],
    cols: 1000,
    rows: 24,
  });

  const id = getString(getRecord(ok, 'session'), 'id');

  await waitFor(async () => {
    const listed = await client.sendRequest('fleet.list');

    expect(listed).toMatchObject({
      fleet: [{ agentSessionID: 'fake-1', pluginDirs: [join(ctx.home, 'plugins', 'band')] }],
    });
  });

  await daemon.restart('SIGKILL');

  const revived = await daemon.openClient();

  await revived.sendHello('atc/test');
  await revived.sendRequest('fleet.restore', { cols: 1000, rows: 24 });

  const screen = await waitFor(async () => {
    const read = await revived.sendRequest('session.screen', { session: id });

    expect(read['text']).toInclude('FAKE_CLAUDE_TERM:');

    return read;
  });

  expect(screen['text']).toInclude(
    `--plugin-dir ${join(ctx.home, 'plugins', 'shared')} --plugin-dir ${join(ctx.home, 'plugins', 'band')} --resume fake-1`,
  );
});

test("it revives a restored session with the config's plugin folders as they stand at the restart, and the spawn's own", async () => {
  const ctx = setupTest();

  mkdirSync(join(ctx.home, 'plugins', 'shared'), { recursive: true });
  mkdirSync(join(ctx.home, 'plugins', 'review'), { recursive: true });
  mkdirSync(join(ctx.home, 'plugins', 'band'), { recursive: true });

  writeFileSync(
    ctx.configPath,
    JSON.stringify({
      agents: {
        claude: { bin: ctx.claude, pluginDirs: ['~/plugins/shared'] },
        grok: { bin: ctx.grok },
      },

      restoreFleetOnRestart: false,
    }),
  );

  const daemon = startDaemonProcess({
    command: ctx.atc,
    home: ctx.home,
    env: { ATC_RESTORE_BOOT_TIMEOUT_MS: '60000' },
  });

  const client = await daemon.openClient();

  await client.sendHello('atc/test');

  const ok = await client.sendRequest('session.spawn', {
    cwd: ctx.home,
    pluginDirs: ['~/plugins/band'],
    cols: 1000,
    rows: 24,
  });

  const id = getString(getRecord(ok, 'session'), 'id');

  await waitFor(async () => {
    const listed = await client.sendRequest('fleet.list');

    expect(listed).toMatchObject({ fleet: [{ agentSessionID: 'fake-1' }] });
  });

  writeFileSync(
    ctx.configPath,
    JSON.stringify({
      agents: {
        claude: { bin: ctx.claude, pluginDirs: ['~/plugins/review'] },
        grok: { bin: ctx.grok },
      },
      restoreFleetOnRestart: false,
    }),
  );

  await daemon.restart('SIGKILL');

  const revived = await daemon.openClient();

  await revived.sendHello('atc/test');
  await revived.sendRequest('fleet.restore', { cols: 1000, rows: 24 });

  const screen = await waitFor(async () => {
    const read = await revived.sendRequest('session.screen', { session: id });

    expect(read['text']).toInclude('FAKE_CLAUDE_TERM:');

    return read;
  });

  expect(screen['text']).toInclude(
    `--plugin-dir ${join(ctx.home, 'plugins', 'review')} --plugin-dir ${join(ctx.home, 'plugins', 'band')} --resume fake-1`,
  );

  expect(screen['text']).not.toInclude(join(ctx.home, 'plugins', 'shared'));
});

test('it lists a restored session whose plugin folder is gone as refused, naming the path', async () => {
  const ctx = setupTest();

  mkdirSync(join(ctx.home, 'plugins', 'band'), { recursive: true });

  writeFileSync(
    ctx.configPath,
    JSON.stringify({
      agents: { claude: { bin: ctx.claude }, grok: { bin: ctx.grok } },

      restoreFleetOnRestart: false,
    }),
  );

  const daemon = startDaemonProcess({ command: ctx.atc, home: ctx.home });

  const client = await daemon.openClient();

  await client.sendHello('atc/test');

  const ok = await client.sendRequest('session.spawn', {
    cwd: ctx.home,
    pluginDirs: ['~/plugins/band'],
    cols: 400,
    rows: 24,
  });

  const id = getString(getRecord(ok, 'session'), 'id');

  await waitFor(async () => {
    const listed = await client.sendRequest('fleet.list');

    expect(listed).toMatchObject({ fleet: [{ agentSessionID: 'fake-1' }] });
  });

  await daemon.restart('SIGKILL');

  rmSync(join(ctx.home, 'plugins', 'band'), { recursive: true });

  const revived = await daemon.openClient();

  await revived.sendHello('atc/test');
  await revived.sendRequest('fleet.restore', { cols: 400, rows: 24 });

  const missing = `plugin folder '${join(ctx.home, 'plugins', 'band')}' does not exist`;

  await waitFor(async () => {
    const record = await revived.sendRequest('session.get', { session: id });

    expect(getString(getRecord(record, 'session'), 'lastMsg')).toInclude(missing);
  });
});

test('it revives a restored session that has no model or effort without either flag', async () => {
  const ctx = setupTest();

  writeFileSync(
    ctx.configPath,
    JSON.stringify({
      agents: { claude: { bin: ctx.claude }, grok: { bin: ctx.grok } },

      restoreFleetOnRestart: false,
    }),
  );

  const daemon = startDaemonProcess({
    command: ctx.atc,
    home: ctx.home,

    // A boot wait far longer than any test, so a revive that boots shows that the start or death of the one before it released the wait.
    env: { ATC_RESTORE_BOOT_TIMEOUT_MS: '60000' },
  });

  const client = await daemon.openClient();

  await client.sendHello('atc/test');

  const ok = await client.sendRequest('session.spawn', { cwd: ctx.home, cols: 400, rows: 24 });

  const id = getString(getRecord(ok, 'session'), 'id');

  await waitFor(async () => {
    const listed = await client.sendRequest('fleet.list');

    expect(listed).toMatchObject({ fleet: [{ agentSessionID: 'fake-1' }] });
  });

  await daemon.restart('SIGKILL');

  const revived = await daemon.openClient();

  await revived.sendHello('atc/test');

  const stored = await revived.sendRequest('fleet.list');

  await revived.sendRequest('fleet.restore', { cols: 400, rows: 24 });

  const screen = await waitFor(async () => {
    const read = await revived.sendRequest('session.screen', { session: id });

    expect(read['text']).toInclude('FAKE_CLAUDE_TERM:');

    return read;
  });

  const [entry] = getRecords(stored, 'fleet');

  invariant(entry !== undefined, 'the stored fleet holds no entry');

  expect(entry).not.toContainAnyKeys(['model', 'effort']);
  expect(screen['text']).toInclude('args: --add-dir ');
  expect(screen['text']).toInclude('--resume fake-1');
});

test('it leaves down across a restart a crashed session that the owner then stopped', async () => {
  const ctx = setupTest();
  const claude = join(ctx.home, 'ending-claude');

  // It runs until the test writes the code it ends with, and logs each start.
  writeFileSync(
    claude,
    '#!/bin/sh\necho start >> "$HOME/starts.log"\nwhile [ ! -s "$HOME/end-code" ]; do sleep 0.05; done\nexit "$(cat "$HOME/end-code")"\n',
    { mode: 0o755 },
  );

  writeFileSync(
    ctx.configPath,
    JSON.stringify({ agents: { claude: { bin: claude } }, restoreFleetOnRestart: false }),
  );

  const daemon = startDaemonProcess({ command: ctx.atc, home: ctx.home });

  const client = await daemon.openClient();

  const events: DaemonEvent[] = [];

  client.onEvent = (event) => {
    events.push(event);
  };

  await client.sendHello('atc/test');

  const spawned = await client.sendRequest('session.spawn', { cwd: ctx.home, cols: 80, rows: 24 });

  const id = getString(getRecord(spawned, 'session'), 'id');

  writeFileSync(join(ctx.home, 'end-code'), '1');

  await waitForEvent(events, { ev: 'SessionState', session: { id, state: 'exited' } });

  const stopped = await client.sendRequest('session.kill', { session: id, stopOnly: true });

  await daemon.restart('SIGKILL');

  const revived = await daemon.openClient();

  await revived.sendHello('atc/test');
  await revived.sendRequest('fleet.restore', { cols: 80, rows: 24 });

  const listed = await revived.sendRequest('session.list');

  expect(stopped).toStrictEqual({ stopped: true });
  expect(listed).toMatchObject({ sessions: [{ id, alive: false, lastMsg: 'killed' }] });
  expect(readFileSync(join(ctx.home, 'starts.log'), 'utf8')).toBe('start\n');
});

test('it leaves down across a daemon crash a session whose agent quit', async () => {
  const ctx = setupTest();
  const claude = join(ctx.home, 'ending-claude');

  // It runs until the test writes the code it ends with, and logs each start.
  writeFileSync(
    claude,
    '#!/bin/sh\necho start >> "$HOME/starts.log"\nwhile [ ! -s "$HOME/end-code" ]; do sleep 0.05; done\nexit "$(cat "$HOME/end-code")"\n',
    { mode: 0o755 },
  );

  writeFileSync(
    ctx.configPath,
    JSON.stringify({ agents: { claude: { bin: claude } }, restoreFleetOnRestart: false }),
  );

  const daemon = startDaemonProcess({ command: ctx.atc, home: ctx.home });

  const client = await daemon.openClient();

  const events: DaemonEvent[] = [];

  client.onEvent = (event) => {
    events.push(event);
  };

  await client.sendHello('atc/test');

  const spawned = await client.sendRequest('session.spawn', { cwd: ctx.home, cols: 80, rows: 24 });

  const id = getString(getRecord(spawned, 'session'), 'id');

  writeFileSync(join(ctx.home, 'end-code'), '0');

  await waitForEvent(events, { ev: 'SessionState', session: { id, state: 'exited' } });

  const store = await openTestStateStore(daemon.paths.dbFile);

  registerTestCleanup(() => store.stop());

  await waitFor(async () => {
    const fleet = await store.loadFleet();

    expect(fleet).toMatchObject([{ sessionID: id, exited: true }]);
  });

  await daemon.restart('SIGKILL');

  const revived = await daemon.openClient();

  await revived.sendHello('atc/test');
  await revived.sendRequest('fleet.restore', { cols: 80, rows: 24 });

  const listed = await revived.sendRequest('session.list');

  expect(listed).toMatchObject({ sessions: [{ id, alive: false }] });
  expect(readFileSync(join(ctx.home, 'starts.log'), 'utf8')).toBe('start\n');
});

test('it starts a session that always crashes once more after a restart, then lists it as crashed', async () => {
  const ctx = setupTest();
  const claude = join(ctx.home, 'ending-claude');

  // It runs until the test writes the code it ends with, and logs each start.
  writeFileSync(
    claude,
    '#!/bin/sh\necho start >> "$HOME/starts.log"\nwhile [ ! -s "$HOME/end-code" ]; do sleep 0.05; done\nexit "$(cat "$HOME/end-code")"\n',
    { mode: 0o755 },
  );

  writeFileSync(
    ctx.configPath,
    JSON.stringify({ agents: { claude: { bin: claude } }, restoreFleetOnRestart: false }),
  );

  const daemon = startDaemonProcess({ command: ctx.atc, home: ctx.home });

  const client = await daemon.openClient();

  const events: DaemonEvent[] = [];

  client.onEvent = (event) => {
    events.push(event);
  };

  await client.sendHello('atc/test');

  const spawned = await client.sendRequest('session.spawn', { cwd: ctx.home, cols: 80, rows: 24 });

  const id = getString(getRecord(spawned, 'session'), 'id');

  writeFileSync(join(ctx.home, 'end-code'), '1');

  await waitForEvent(events, { ev: 'SessionState', session: { id, state: 'exited' } });

  await daemon.restart('SIGKILL');

  const first = await daemon.openClient();

  await first.sendHello('atc/test');
  await first.sendRequest('fleet.restore', { cols: 80, rows: 24 });

  await waitFor(async () => {
    const crashed = await first.sendRequest('session.list');

    expect(crashed).toMatchObject({
      sessions: [{ id, alive: false, lastMsg: 'crashed right after a restore' }],
    });
  });

  await daemon.restart('SIGKILL');

  const second = await daemon.openClient();

  await second.sendHello('atc/test');
  await second.sendRequest('fleet.restore', { cols: 80, rows: 24 });

  const listed = await second.sendRequest('session.list');

  expect(listed).toMatchObject({
    sessions: [{ id, state: 'exited', alive: false, lastMsg: 'crashed right after a restore' }],
  });

  expect(readFileSync(join(ctx.home, 'starts.log'), 'utf8')).toBe('start\nstart\n');
});
