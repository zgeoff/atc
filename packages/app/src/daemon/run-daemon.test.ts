import { expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { buildDaemonStatePaths } from '@atc/config';
import { buildStubClock } from '@atc/core/test-utils/build-stub-clock';
import { getRecord } from '@atc/core/test-utils/get-record';
import { getString } from '@atc/core/test-utils/get-string';
import { createStubExecutionProvider } from '@atc/execution-local/test-utils/create-stub-execution-provider';
import { buildMockAgentAdapter } from '@atc/plugin-api/test-utils/build-mock-agent-adapter';
import { waitForEvent } from '@atc/protocol/test-utils/wait-for-event';
import { waitFor } from '@zgeoff/testing';
import { startStubAgentDaemon } from '../test-utils/start-stub-agent-daemon';
import { startTestDaemon } from '../test-utils/start-test-daemon';

function setupTest() {
  return startStubAgentDaemon();
}

test('it writes the bridge mod again and notes it in the feed for a remote session whose tap stays gone', async () => {
  const clock = buildStubClock(0);

  const daemon = await startTestDaemon({
    prefix: 'atc-bridge-revival-',
    options: (paths) => {
      const provider = {
        ...createStubExecutionProvider({ kind: 'remote-vm-like', remote: true }),
        readGuest: () =>
          Promise.resolve({
            directory: join(paths.directory, 'guest'),
            atc: '/opt/atc/bin/atc',
            signIn: null,
          }),
      };

      return {
        adapter: buildMockAgentAdapter({
          takesMessages: true,
          planGuestBridgeFiles: (atc) => ({
            'atc-bridge/hooks/atc-cli.ts': `export const ATC_CLI = ["${atc}"];\n`,
          }),
        }),
        targets: [{ id: 'box', kind: provider.kind, options: {}, identity: 'test:box', provider }],
        defaultTarget: 'box',
        clock,
      };
    },
  });

  const spawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    cols: 80,
    rows: 24,
  });

  const id = String(getRecord(spawned, 'session')['id']);

  const tap = await daemon.openClient();

  await tap.sendRequest('session.tap', { session: id });

  tap.stop();

  await waitFor(() => {
    expect(clock.collectPending()).toContain(30_000);
  });

  clock.advance(30_000);

  await waitFor(() => {
    expect(daemon.events).toPartiallyContain({
      ev: 'SessionNote',
      sessionID: id,
      kind: 'progress',
    });
  });

  expect(
    readFileSync(
      join(daemon.directory, 'guest', 'sessions', id, 'atc-bridge', 'hooks', 'atc-cli.ts'),
      'utf8',
    ),
  ).toBe('export const ATC_CLI = ["/opt/atc/bin/atc"];\n');
});

test('it writes the bridge mod again for a started remote session that never attached a tap, which then takes messages once one attaches', async () => {
  const clock = buildStubClock(0);

  const daemon = await startTestDaemon({
    prefix: 'atc-bridge-revival-',
    options: (paths) => {
      const provider = {
        ...createStubExecutionProvider({ kind: 'remote-vm-like', remote: true }),
        readGuest: () =>
          Promise.resolve({
            directory: join(paths.directory, 'guest'),
            atc: '/opt/atc/bin/atc',
            signIn: null,
          }),
      };

      return {
        adapter: buildMockAgentAdapter({
          takesMessages: true,
          planHookEvents: () => ({ events: [{ kind: 'started' }] }),
          planGuestBridgeFiles: (atc) => ({
            'atc-bridge/hooks/atc-cli.ts': `export const ATC_CLI = ["${atc}"];\n`,
          }),
        }),
        targets: [{ id: 'box', kind: provider.kind, options: {}, identity: 'test:box', provider }],
        defaultTarget: 'box',
        clock,
      };
    },
  });

  const spawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    cols: 80,
    rows: 24,
  });

  const id = String(getRecord(spawned, 'session')['id']);

  await daemon.sendHookLines({ atcId: id, event: 'SessionStart', payload: {} });

  await waitFor(() => {
    expect(clock.collectPending()).toContain(10_000);
  });

  clock.advance(10_000);

  await waitFor(() => {
    expect(daemon.events).toPartiallyContain({
      ev: 'SessionNote',
      sessionID: id,
      kind: 'progress',
    });
  });

  clock.advance(5000);

  const refused = await daemon.client
    .sendRequest('session.message', { session: id, text: 'before the tap' })
    .then(
      () => null,
      (error: unknown) => error,
    );

  const tap = await daemon.openClient();

  await tap.sendRequest('session.tap', { session: id });

  const sent = await daemon.client.sendRequest('session.message', {
    session: id,
    text: 'after the tap',
  });

  expect(
    readFileSync(
      join(daemon.directory, 'guest', 'sessions', id, 'atc-bridge', 'hooks', 'atc-cli.ts'),
      'utf8',
    ),
  ).toBe('export const ATC_CLI = ["/opt/atc/bin/atc"];\n');

  expect(refused).toMatchObject({
    code: 'unsupported',
    message: `session '${id}' never attached a message tap`,
  });

  expect(sent).toStrictEqual({ message: expect.toStartWith('m-'), status: 'queued' });
});

test('it stops the daemon when its handle is disposed', async () => {
  const ctx = await startTestDaemon({
    mainClient: false,
    prefix: 'atc-daemon-',

    options: () => ({ adapter: buildMockAgentAdapter() }),
  });

  await ctx.daemon[Symbol.asyncDispose]();

  const statePaths = buildDaemonStatePaths(dirname(ctx.dbPath));

  expect(existsSync(statePaths.recordFile)).toBeFalse();
});

test('it releases nothing again when a stopped handle is disposed', async () => {
  const ctx = await startTestDaemon({
    mainClient: false,
    prefix: 'atc-daemon-',

    options: () => ({ adapter: buildMockAgentAdapter() }),
  });

  const stopped = ctx.daemon;

  await ctx.restart();

  const disposed = stopped[Symbol.asyncDispose]();

  await expect(disposed).toResolve();

  const statePaths = buildDaemonStatePaths(dirname(ctx.dbPath));

  expect(existsSync(statePaths.recordFile)).toBeTrue();
});

test('it spawns a session and broadcasts SessionAdded to every client', async () => {
  const ctx = await setupTest();
  const actor = await ctx.daemon.openClient();

  const actorEvents: unknown[] = [];

  actor.onEvent = (event) => {
    actorEvents.push(event);
  };

  const ok = await actor.sendRequest('session.spawn', { cwd: ctx.home, cols: 80, rows: 24 });
  const added = await waitForEvent(ctx.daemon.events, { ev: 'SessionAdded' });

  await waitFor(() => {
    expect(actorEvents).toContainEqual(added);
  });

  expect(ok).toStrictEqual({
    session: expect.objectContaining({ mode: 'pty', alive: true }),
  });

  expect(added).toMatchObject({
    session: { id: getRecord(ok, 'session')['id'], cwd: ctx.home, state: 'working' },
  });
});

test('it turns hook notifications into SessionState broadcasts', async () => {
  const ctx = await setupTest();

  await ctx.daemon.client.sendRequest('session.spawn', { cwd: ctx.home, cols: 80, rows: 24 });

  const changed = await waitForEvent(ctx.daemon.events, {
    ev: 'SessionState',
    session: { state: 'blocked' },
  });

  const listed = await ctx.daemon.client.sendRequest('session.list');

  expect(changed).toMatchObject({ session: { lastMsg: 'needs permission' } });

  expect(listed).toMatchObject({
    sessions: [{ state: 'blocked', lastMsg: 'needs permission', agentSessionID: 'fake-1' }],
  });
});

test('it renames and pins a session through session.update', async () => {
  const ctx = await setupTest();

  const ok = await ctx.daemon.client.sendRequest('session.spawn', {
    cwd: ctx.home,
    cols: 80,
    rows: 24,
  });

  const id = getString(getRecord(ok, 'session'), 'id');

  await ctx.daemon.client.sendRequest('session.update', {
    session: id,
    name: 'auth-bug',
    pinned: true,
  });

  const renamed = await waitForEvent(ctx.daemon.events, { ev: 'SessionRenamed', name: 'auth-bug' });
  const listed = await ctx.daemon.client.sendRequest('session.list');

  expect(renamed).toMatchObject({ sessionID: id, namedBy: 'user' });
  expect(listed).toMatchObject({ sessions: [{ name: 'auth-bug', pinned: true, namedBy: 'user' }] });
});

test('it unpins a pinned session through session.update', async () => {
  const ctx = await setupTest();

  const ok = await ctx.daemon.client.sendRequest('session.spawn', {
    cwd: ctx.home,
    cols: 80,
    rows: 24,
  });

  const id = getString(getRecord(ok, 'session'), 'id');

  await ctx.daemon.client.sendRequest('session.update', { session: id, pinned: true });
  await ctx.daemon.client.sendRequest('session.update', { session: id, pinned: false });

  const listed = await ctx.daemon.client.sendRequest('session.list');

  expect(listed).toMatchObject({ sessions: [{ id, pinned: false }] });
});

test('it rejects session.update on an unknown session with no_such_session', async () => {
  const ctx = await setupTest();

  expect(
    ctx.daemon.client.sendRequest('session.update', { session: 'nope', name: 'x' }),
  ).rejects.toMatchObject({ code: 'no_such_session' });
});

test('it kills a live session to exited', async () => {
  const ctx = await setupTest();

  const ok = await ctx.daemon.client.sendRequest('session.spawn', {
    cwd: ctx.home,
    cols: 80,
    rows: 24,
  });

  const id = getString(getRecord(ok, 'session'), 'id');

  await ctx.daemon.client.sendRequest('session.kill', { session: id });

  const killed = await waitForEvent(ctx.daemon.events, {
    ev: 'SessionState',
    session: { lastMsg: 'killed' },
  });

  const listed = await ctx.daemon.client.sendRequest('session.list');

  expect(killed).toMatchObject({ session: { id, state: 'exited', alive: false } });
  expect(listed).toMatchObject({ sessions: [{ id, state: 'exited', alive: false }] });
});

test('it removes a killed session on a second kill', async () => {
  const ctx = await setupTest();

  const ok = await ctx.daemon.client.sendRequest('session.spawn', {
    cwd: ctx.home,
    cols: 80,
    rows: 24,
  });

  const id = getString(getRecord(ok, 'session'), 'id');

  await ctx.daemon.client.sendRequest('session.kill', { session: id });

  await waitForEvent(ctx.daemon.events, { ev: 'SessionState', session: { lastMsg: 'killed' } });

  await ctx.daemon.client.sendRequest('session.kill', { session: id });

  const removed = await waitForEvent(ctx.daemon.events, { ev: 'SessionRemoved' });
  const listed = await ctx.daemon.client.sendRequest('session.list');

  expect(removed).toMatchObject({ sessionID: id });
  expect(listed).toStrictEqual({ sessions: [] });
});

test('it builds a resume command once the claude id is captured', async () => {
  const ctx = await setupTest();

  const ok = await ctx.daemon.client.sendRequest('session.spawn', {
    cwd: ctx.home,
    cols: 80,
    rows: 24,
  });

  const id = getString(getRecord(ok, 'session'), 'id');

  await waitForEvent(ctx.daemon.events, {
    ev: 'SessionState',
    session: { agentSessionID: 'fake-1' },
  });

  const answer = await ctx.daemon.client.sendRequest('session.resumeCommand', { session: id });

  expect(answer).toStrictEqual({
    command: `cd '${ctx.home}' && ${ctx.agents.bins.claude} --resume fake-1`,
  });
});

test('it broadcasts PermissionRequested when a session needs input', async () => {
  const ctx = await setupTest();

  const ok = await ctx.daemon.client.sendRequest('session.spawn', {
    cwd: ctx.home,
    cols: 80,
    rows: 24,
  });

  const requested = await waitForEvent(ctx.daemon.events, { ev: 'PermissionRequested' });

  expect(requested).toMatchObject({
    sessionID: getRecord(ok, 'session')['id'],
    message: 'needs permission',
    respondable: false,
    request: expect.toBeString(),
  });
});

test('it answers permission.respond on a keystroke-only request with unsupported', async () => {
  const ctx = await setupTest();

  await ctx.daemon.client.sendRequest('session.spawn', { cwd: ctx.home, cols: 80, rows: 24 });

  const requested = await waitForEvent(ctx.daemon.events, { ev: 'PermissionRequested' });

  expect(
    ctx.daemon.client.sendRequest('permission.respond', {
      request: getString(requested, 'request'),
      decision: 'allow',
    }),
  ).rejects.toMatchObject({ code: 'unsupported' });
});

test('it resolves a pending permission request as dismissed when the session dies', async () => {
  const ctx = await setupTest();

  const ok = await ctx.daemon.client.sendRequest('session.spawn', {
    cwd: ctx.home,
    cols: 80,
    rows: 24,
  });

  const id = getString(getRecord(ok, 'session'), 'id');

  const requested = await waitForEvent(ctx.daemon.events, { ev: 'PermissionRequested' });

  const request = getString(requested, 'request');

  await ctx.daemon.client.sendRequest('session.kill', { session: id });

  const resolved = await waitForEvent(ctx.daemon.events, { ev: 'PermissionResolved', request });

  expect(resolved).toMatchObject({ decision: 'dismissed' });
});

test('it keeps the last screen of a killed session readable', async () => {
  const ctx = await setupTest();

  const ok = await ctx.daemon.client.sendRequest('session.spawn', {
    cwd: ctx.home,
    cols: 80,
    rows: 24,
  });

  const id = getString(getRecord(ok, 'session'), 'id');

  await waitFor(async () => {
    const read = await ctx.daemon.client.sendRequest('session.screen', { session: id });

    expect(read['text']).toInclude('FAKE_CLAUDE_UP');
  });

  await ctx.daemon.client.sendRequest('session.kill', { session: id });

  await waitForEvent(ctx.daemon.events, { ev: 'SessionState', session: { lastMsg: 'killed' } });

  const screen = await ctx.daemon.client.sendRequest('session.screen', { session: id });

  expect(screen['text']).toInclude('FAKE_CLAUDE_UP');
});

test.each([
  ['session.input', { data: 'x' }],
  ['session.submit', { text: 'x' }],
  ['session.attach', { cols: 80, rows: 24 }],
])('it answers %s on a dead session with session_dead', async (method, params) => {
  const ctx = await setupTest();

  const ok = await ctx.daemon.client.sendRequest('session.spawn', {
    cwd: ctx.home,
    cols: 80,
    rows: 24,
  });

  const id = getString(getRecord(ok, 'session'), 'id');

  await ctx.daemon.client.sendRequest('session.kill', { session: id });

  await waitForEvent(ctx.daemon.events, { ev: 'SessionState', session: { lastMsg: 'killed' } });

  expect(ctx.daemon.client.sendRequest(method, { session: id, ...params })).rejects.toMatchObject({
    code: 'session_dead',
  });
});

test("it reports a session's pending prompt through session.get while it needs you", async () => {
  const ctx = await setupTest();

  const start = Date.now();

  const ok = await ctx.daemon.client.sendRequest('session.spawn', {
    cwd: ctx.home,
    name: 'pending-check',
    prompt: 'fix the auth bug',
    cols: 80,
    rows: 24,
  });

  const id = getString(getRecord(ok, 'session'), 'id');

  await waitForEvent(ctx.daemon.events, { ev: 'SessionState', session: { state: 'blocked' } });

  const record = await ctx.daemon.client.sendRequest('session.get', { session: id });

  expect(record).toMatchObject({
    prompt: 'fix the auth bug',
    pending: { message: 'needs permission' },
    result: null,
    session: { state: 'blocked' },
  });

  expect(record['lastActivityAt']).toBeWithin(start, Date.now() + 1);
});

test("it reports a finished turn's last message through session.get", async () => {
  const ctx = await setupTest();

  ctx.agents.loadEvents('claude', [
    { hook_event_name: 'Stop', session_id: 'fake-1', last_assistant_message: 'All tests pass.' },
  ]);

  const ok = await ctx.daemon.client.sendRequest('session.spawn', {
    cwd: ctx.home,
    cols: 80,
    rows: 24,
  });

  const id = getString(getRecord(ok, 'session'), 'id');

  await waitForEvent(ctx.daemon.events, { ev: 'SessionState', session: { state: 'done' } });

  const record = await ctx.daemon.client.sendRequest('session.get', { session: id });

  expect(record).toMatchObject({ result: 'All tests pass.', pending: null });
});

test('it leaves only the finished child record in the descriptor once the agent exits', async () => {
  const daemon = await startTestDaemon({
    prefix: 'atc-status-records-',
    options: () => ({
      adapter: buildMockAgentAdapter({
        planSpawn: () => ({
          bin: 'bash',
          args: [
            '-c',
            String.raw`sleep 1; printf '\033]7501;state=working\033\\'; printf '\033]7501;state=done:id=build:title=QnVpbGQ=\033\\'; printf '\033]7501;state=blocked:kind=question:id=deploy\033\\'; sleep 1`,
          ],
        }),
      }),
    }),
  });

  const spawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    cols: 60,
    rows: 12,
  });

  const sessionID = getRecord(spawned, 'session')['id'];

  await waitFor(async () => {
    const list = await daemon.client.sendRequest('session.list');

    expect(list['sessions']).toStrictEqual([
      expect.objectContaining({
        id: sessionID,
        state: 'exited',
        statusRecords: [{ id: 'build', state: 'done', title: 'Build' }],
      }),
    ]);
  });
});

test('it lists the child records of a running agent, so a client reads them while they hold', async () => {
  const daemon = await startTestDaemon({
    prefix: 'atc-status-records-',
    options: () => ({
      adapter: buildMockAgentAdapter({
        planSpawn: () => ({
          bin: 'bash',
          args: [
            '-c',
            String.raw`sleep 1; printf '\033]7501;state=working\033\\'; printf '\033]7501;state=blocked:kind=question:id=deploy\033\\'; sleep 30`,
          ],
        }),
      }),
    }),
  });

  await daemon.client.sendRequest('session.spawn', { cwd: daemon.directory, cols: 60, rows: 12 });

  await waitFor(async () => {
    const list = await daemon.client.sendRequest('session.list');

    expect(list['sessions']).toStrictEqual([
      expect.objectContaining({
        statusRecords: [{ id: 'deploy', state: 'blocked', kind: 'question' }],
      }),
    ]);
  });
});
