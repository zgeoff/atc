import { expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { buildDaemonStatePaths } from '@atc/config';
import { buildStubClock } from '@atc/core/test-utils/build-stub-clock';
import { getRecord } from '@atc/core/test-utils/get-record';
import { getString } from '@atc/core/test-utils/get-string';
import { createStubFailingAgentAdapter } from '@atc/daemon/test-utils/create-stub-failing-agent-adapter';
import type { TestDaemonConfig } from '@atc/daemon/test-utils/start-test-daemon';
import { createStubExecutionProvider } from '@atc/execution-local/test-utils/create-stub-execution-provider';
import { createStubSoftKillProvider } from '@atc/execution-local/test-utils/create-stub-soft-kill-provider';
import { buildMockAgentAdapter } from '@atc/plugin-api/test-utils/build-mock-agent-adapter';
import { waitForEvent } from '@atc/protocol/test-utils/wait-for-event';
import { createStateStore } from '@atc/store';
import { readOnlyEffectRef } from '@atc/store/test-utils/read-only-effect-ref';
import { registerTestCleanup, waitFor } from '@zgeoff/testing';
import { createTempDir } from '@zgeoff/testing/fs';
import { startStubAgentDaemon } from '../test-utils/start-stub-agent-daemon';
import { startTestDaemon } from '../test-utils/start-test-daemon';

function setupTest() {
  return {
    startStubDaemon: () => startStubAgentDaemon(),
    startDaemon: <const Config extends TestDaemonConfig>(config: Config) =>
      startTestDaemon<Config>({ prefix: 'atc-daemon-', ...config }),
  };
}

test('it writes the bridge mod again and notes it in the feed for a remote session whose tap stays gone', async () => {
  const clock = buildStubClock(0);
  const ctx = setupTest();

  const daemon = await ctx.startDaemon({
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
  const ctx = setupTest();

  const daemon = await ctx.startDaemon({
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
  const ctx = setupTest();

  const started = await ctx.startDaemon({
    mainClient: false,
    prefix: 'atc-daemon-',

    options: () => ({ adapter: buildMockAgentAdapter() }),
  });

  await started.daemon[Symbol.asyncDispose]();

  const statePaths = buildDaemonStatePaths(dirname(started.dbPath));

  expect(existsSync(statePaths.recordFile)).toBeFalse();
});

test('it releases nothing again when a stopped handle is disposed', async () => {
  const ctx = setupTest();

  const started = await ctx.startDaemon({
    mainClient: false,
    prefix: 'atc-daemon-',

    options: () => ({ adapter: buildMockAgentAdapter() }),
  });

  const stopped = started.daemon;

  await started.restart();

  const disposed = stopped[Symbol.asyncDispose]();

  await expect(disposed).toResolve();

  const statePaths = buildDaemonStatePaths(dirname(started.dbPath));

  expect(existsSync(statePaths.recordFile)).toBeTrue();
});

test('it spawns a session and broadcasts SessionAdded to every client', async () => {
  const ctx = setupTest();

  const stubbed = await ctx.startStubDaemon();
  const actor = await stubbed.daemon.openClient();

  const actorEvents: unknown[] = [];

  actor.onEvent = (event) => {
    actorEvents.push(event);
  };

  const ok = await actor.sendRequest('session.spawn', { cwd: stubbed.home, cols: 80, rows: 24 });
  const added = await waitForEvent(stubbed.daemon.events, { ev: 'SessionAdded' });

  await waitFor(() => {
    expect(actorEvents).toContainEqual(added);
  });

  expect(ok).toStrictEqual({
    session: expect.objectContaining({ mode: 'pty', alive: true }),
  });

  expect(added).toMatchObject({
    session: { id: getRecord(ok, 'session')['id'], cwd: stubbed.home, state: 'working' },
  });
});

test('it turns hook notifications into SessionState broadcasts', async () => {
  const ctx = setupTest();

  const stubbed = await ctx.startStubDaemon();

  await stubbed.daemon.client.sendRequest('session.spawn', {
    cwd: stubbed.home,
    cols: 80,
    rows: 24,
  });

  const changed = await waitForEvent(stubbed.daemon.events, {
    ev: 'SessionState',
    session: { state: 'blocked' },
  });

  const listed = await stubbed.daemon.client.sendRequest('session.list');

  expect(changed).toMatchObject({ session: { lastMsg: 'needs permission' } });

  expect(listed).toMatchObject({
    sessions: [{ state: 'blocked', lastMsg: 'needs permission', agentSessionID: 'fake-1' }],
  });
});

test('it renames and pins a session through session.update', async () => {
  const ctx = setupTest();

  const stubbed = await ctx.startStubDaemon();

  const ok = await stubbed.daemon.client.sendRequest('session.spawn', {
    cwd: stubbed.home,
    cols: 80,
    rows: 24,
  });

  const id = getString(getRecord(ok, 'session'), 'id');

  await stubbed.daemon.client.sendRequest('session.update', {
    session: id,
    name: 'auth-bug',
    pinned: true,
  });

  const renamed = await waitForEvent(stubbed.daemon.events, {
    ev: 'SessionRenamed',
    name: 'auth-bug',
  });

  const listed = await stubbed.daemon.client.sendRequest('session.list');

  expect(renamed).toMatchObject({ sessionID: id, namedBy: 'user' });
  expect(listed).toMatchObject({ sessions: [{ name: 'auth-bug', pinned: true, namedBy: 'user' }] });
});

test('it unpins a pinned session through session.update', async () => {
  const ctx = setupTest();

  const stubbed = await ctx.startStubDaemon();

  const ok = await stubbed.daemon.client.sendRequest('session.spawn', {
    cwd: stubbed.home,
    cols: 80,
    rows: 24,
  });

  const id = getString(getRecord(ok, 'session'), 'id');

  await stubbed.daemon.client.sendRequest('session.update', { session: id, pinned: true });
  await stubbed.daemon.client.sendRequest('session.update', { session: id, pinned: false });

  const listed = await stubbed.daemon.client.sendRequest('session.list');

  expect(listed).toMatchObject({ sessions: [{ id, pinned: false }] });
});

test('it rejects session.update on an unknown session with no_such_session', async () => {
  const ctx = setupTest();

  const stubbed = await ctx.startStubDaemon();

  expect(
    stubbed.daemon.client.sendRequest('session.update', { session: 'nope', name: 'x' }),
  ).rejects.toMatchObject({ code: 'no_such_session' });
});

test('it kills a live session to exited', async () => {
  const ctx = setupTest();

  const stubbed = await ctx.startStubDaemon();

  const ok = await stubbed.daemon.client.sendRequest('session.spawn', {
    cwd: stubbed.home,
    cols: 80,
    rows: 24,
  });

  const id = getString(getRecord(ok, 'session'), 'id');

  await stubbed.daemon.client.sendRequest('session.kill', { session: id });

  const killed = await waitForEvent(stubbed.daemon.events, {
    ev: 'SessionState',
    session: { lastMsg: 'killed' },
  });

  const listed = await stubbed.daemon.client.sendRequest('session.list');

  expect(killed).toMatchObject({ session: { id, state: 'exited', alive: false } });
  expect(listed).toMatchObject({ sessions: [{ id, state: 'exited', alive: false }] });
});

test('it removes a killed session on a second kill', async () => {
  const ctx = setupTest();

  const stubbed = await ctx.startStubDaemon();

  const ok = await stubbed.daemon.client.sendRequest('session.spawn', {
    cwd: stubbed.home,
    cols: 80,
    rows: 24,
  });

  const id = getString(getRecord(ok, 'session'), 'id');

  await stubbed.daemon.client.sendRequest('session.kill', { session: id });

  await waitForEvent(stubbed.daemon.events, { ev: 'SessionState', session: { lastMsg: 'killed' } });

  await stubbed.daemon.client.sendRequest('session.kill', { session: id });

  const removed = await waitForEvent(stubbed.daemon.events, { ev: 'SessionRemoved' });
  const listed = await stubbed.daemon.client.sendRequest('session.list');

  expect(removed).toMatchObject({ sessionID: id });
  expect(listed).toStrictEqual({ sessions: [] });
});

test('it builds a resume command once the claude id is captured', async () => {
  const ctx = setupTest();

  const stubbed = await ctx.startStubDaemon();

  const ok = await stubbed.daemon.client.sendRequest('session.spawn', {
    cwd: stubbed.home,
    cols: 80,
    rows: 24,
  });

  const id = getString(getRecord(ok, 'session'), 'id');

  await waitForEvent(stubbed.daemon.events, {
    ev: 'SessionState',
    session: { agentSessionID: 'fake-1' },
  });

  const answer = await stubbed.daemon.client.sendRequest('session.resumeCommand', { session: id });

  expect(answer).toStrictEqual({
    command: `cd '${stubbed.home}' && ${stubbed.agents.bins.claude} --resume fake-1`,
  });
});

test('it broadcasts PermissionRequested when a session needs input', async () => {
  const ctx = setupTest();

  const stubbed = await ctx.startStubDaemon();

  const ok = await stubbed.daemon.client.sendRequest('session.spawn', {
    cwd: stubbed.home,
    cols: 80,
    rows: 24,
  });

  const requested = await waitForEvent(stubbed.daemon.events, { ev: 'PermissionRequested' });

  expect(requested).toMatchObject({
    sessionID: getRecord(ok, 'session')['id'],
    message: 'needs permission',
    respondable: false,
    request: expect.toBeString(),
  });
});

test('it answers permission.respond on a keystroke-only request with unsupported', async () => {
  const ctx = setupTest();

  const stubbed = await ctx.startStubDaemon();

  await stubbed.daemon.client.sendRequest('session.spawn', {
    cwd: stubbed.home,
    cols: 80,
    rows: 24,
  });

  const requested = await waitForEvent(stubbed.daemon.events, { ev: 'PermissionRequested' });

  expect(
    stubbed.daemon.client.sendRequest('permission.respond', {
      request: getString(requested, 'request'),
      decision: 'allow',
    }),
  ).rejects.toMatchObject({ code: 'unsupported' });
});

test('it resolves a pending permission request as dismissed when the session dies', async () => {
  const ctx = setupTest();

  const stubbed = await ctx.startStubDaemon();

  const ok = await stubbed.daemon.client.sendRequest('session.spawn', {
    cwd: stubbed.home,
    cols: 80,
    rows: 24,
  });

  const id = getString(getRecord(ok, 'session'), 'id');

  const requested = await waitForEvent(stubbed.daemon.events, { ev: 'PermissionRequested' });

  const request = getString(requested, 'request');

  await stubbed.daemon.client.sendRequest('session.kill', { session: id });

  const resolved = await waitForEvent(stubbed.daemon.events, { ev: 'PermissionResolved', request });

  expect(resolved).toMatchObject({ decision: 'dismissed' });
});

test('it keeps the last screen of a killed session readable', async () => {
  const ctx = setupTest();

  const stubbed = await ctx.startStubDaemon();

  const ok = await stubbed.daemon.client.sendRequest('session.spawn', {
    cwd: stubbed.home,
    cols: 80,
    rows: 24,
  });

  const id = getString(getRecord(ok, 'session'), 'id');

  await waitFor(async () => {
    const read = await stubbed.daemon.client.sendRequest('session.screen', { session: id });

    expect(read['text']).toInclude('FAKE_CLAUDE_UP');
  });

  await stubbed.daemon.client.sendRequest('session.kill', { session: id });

  await waitForEvent(stubbed.daemon.events, { ev: 'SessionState', session: { lastMsg: 'killed' } });

  const screen = await stubbed.daemon.client.sendRequest('session.screen', { session: id });

  expect(screen['text']).toInclude('FAKE_CLAUDE_UP');
});

test.each([
  ['session.input', { data: 'x' }],
  ['session.submit', { text: 'x' }],
  ['session.attach', { cols: 80, rows: 24 }],
])('it answers %s on a dead session with session_dead', async (method, params) => {
  const ctx = setupTest();

  const stubbed = await ctx.startStubDaemon();

  const ok = await stubbed.daemon.client.sendRequest('session.spawn', {
    cwd: stubbed.home,
    cols: 80,
    rows: 24,
  });

  const id = getString(getRecord(ok, 'session'), 'id');

  await stubbed.daemon.client.sendRequest('session.kill', { session: id });

  await waitForEvent(stubbed.daemon.events, { ev: 'SessionState', session: { lastMsg: 'killed' } });

  expect(
    stubbed.daemon.client.sendRequest(method, { session: id, ...params }),
  ).rejects.toMatchObject({
    code: 'session_dead',
  });
});

test("it reports a session's pending prompt through session.get while it needs you", async () => {
  const ctx = setupTest();

  const stubbed = await ctx.startStubDaemon();

  const start = Date.now();

  const ok = await stubbed.daemon.client.sendRequest('session.spawn', {
    cwd: stubbed.home,
    name: 'pending-check',
    prompt: 'fix the auth bug',
    cols: 80,
    rows: 24,
  });

  const id = getString(getRecord(ok, 'session'), 'id');

  await waitForEvent(stubbed.daemon.events, { ev: 'SessionState', session: { state: 'blocked' } });

  const record = await stubbed.daemon.client.sendRequest('session.get', { session: id });

  expect(record).toMatchObject({
    prompt: 'fix the auth bug',
    pending: { message: 'needs permission' },
    result: null,
    session: { state: 'blocked' },
  });

  expect(record['lastActivityAt']).toBeWithin(start, Date.now() + 1);
});

test("it reports a finished turn's last message through session.get", async () => {
  const ctx = setupTest();

  const stubbed = await ctx.startStubDaemon();

  stubbed.agents.loadEvents('claude', [
    { hook_event_name: 'Stop', session_id: 'fake-1', last_assistant_message: 'All tests pass.' },
  ]);

  const ok = await stubbed.daemon.client.sendRequest('session.spawn', {
    cwd: stubbed.home,
    cols: 80,
    rows: 24,
  });

  const id = getString(getRecord(ok, 'session'), 'id');

  await waitForEvent(stubbed.daemon.events, { ev: 'SessionState', session: { state: 'done' } });

  const record = await stubbed.daemon.client.sendRequest('session.get', { session: id });

  expect(record).toMatchObject({ result: 'All tests pass.', pending: null });
});

test('it leaves only the finished child record in the descriptor once the agent exits', async () => {
  const ctx = setupTest();

  const daemon = await ctx.startDaemon({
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
  const ctx = setupTest();

  const daemon = await ctx.startDaemon({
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

test('it answers outcome_unknown with its claim when killing a failed spawn throws', async () => {
  const stub = await createStubFailingAgentAdapter({
    firstPlan: { bin: 'sleep', args: ['30'] },
    laterPlan: { bin: 'sleep', args: ['30'] },
    failedReads: 2,
    ready: null,
  });

  const ctx = setupTest();

  const daemon = await ctx.startDaemon({
    prefix: 'atc-idempotency-',
    options: () => ({ adapter: stub.adapter }),
  });

  const spawned = daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    cols: 80,
    rows: 24,
    idempotencyKey: 'k-1',
  });

  await Promise.allSettled([spawned]);

  const store = await createStateStore(daemon.dbPath);

  registerTestCleanup(() => store.stop());

  const claim = await readOnlyEffectRef(store);

  expect(spawned).rejects.toMatchObject({
    code: 'outcome_unknown',
    data: { effectRef: claim },
  });
});

test('it keeps the key as outcome_unknown when killing a failed spawn throws, so a retry spawns nothing', async () => {
  const stub = await createStubFailingAgentAdapter({
    firstPlan: { bin: 'sleep', args: ['30'] },
    laterPlan: { bin: 'sleep', args: ['30'] },
    failedReads: 2,
    ready: null,
  });

  const ctx = setupTest();

  const daemon = await ctx.startDaemon({
    prefix: 'atc-idempotency-',
    options: () => ({ adapter: stub.adapter }),
  });

  const params = { cwd: daemon.directory, cols: 80, rows: 24, idempotencyKey: 'k-1' };

  await Promise.allSettled([daemon.client.sendRequest('session.spawn', params)]);

  const store = await createStateStore(daemon.dbPath);

  registerTestCleanup(() => store.stop());

  const claim = await readOnlyEffectRef(store);

  const retried = daemon.client.sendRequest('session.spawn', params);

  await Promise.allSettled([retried]);

  const list = await daemon.client.sendRequest('session.list');

  expect(retried).rejects.toMatchObject({
    code: 'outcome_unknown',
    data: { effectRef: claim },
  });

  expect(stub.countPlans()).toBe(1);
  expect(list['sessions']).not.toContainEqual(expect.objectContaining({ alive: true }));
});

test('it ends a failed spawn that ignores its kill with a forced kill before it answers', async () => {
  const pids = createTempDir('atc-idempotency-pid-');
  const pidPipe = join(pids.path, 'child.pid');

  const stub = await createStubFailingAgentAdapter({
    firstPlan: {
      bin: 'bash',
      args: ['-c', `trap '' HUP; echo $$ > '${pidPipe}'; exec sleep 10`],
    },
    laterPlan: { bin: 'sleep', args: ['30'] },
    failedReads: 1,
    ready: { path: pidPipe, timeoutMs: 5000 },
  });

  const ctx = setupTest();

  const daemon = await ctx.startDaemon({
    prefix: 'atc-idempotency-',
    options: () => ({
      adapter: stub.adapter,

      // Long enough for a forced kill to land, short of the 2 s default.
      failedSpawnExitWaitMs: 500,
    }),
  });

  const spawned = daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    cols: 80,
    rows: 24,
    idempotencyKey: 'k-1',
  });

  await Promise.allSettled([spawned]);

  const pid = stub.getReadyPID();

  expect(spawned).rejects.toMatchObject({ code: 'internal' });
  expect(() => process.kill(pid, 0)).toThrowWithMessage(Error, /ESRCH/u);
});

test('it completes the rollback of a failed spawn that ignores its kill, so a retry spawns once', async () => {
  const pids = createTempDir('atc-idempotency-pid-');
  const pidPipe = join(pids.path, 'child.pid');

  const stub = await createStubFailingAgentAdapter({
    firstPlan: {
      bin: 'bash',
      args: ['-c', `trap '' HUP; echo $$ > '${pidPipe}'; exec sleep 10`],
    },
    laterPlan: { bin: 'sleep', args: ['30'] },
    failedReads: 1,
    ready: { path: pidPipe, timeoutMs: 5000 },
  });

  const ctx = setupTest();

  const daemon = await ctx.startDaemon({
    prefix: 'atc-idempotency-',
    options: () => ({
      adapter: stub.adapter,

      // Long enough for a forced kill to land, short of the 2 s default.
      failedSpawnExitWaitMs: 500,
    }),
  });

  const params = { cwd: daemon.directory, cols: 80, rows: 24, idempotencyKey: 'k-1' };

  await Promise.allSettled([daemon.client.sendRequest('session.spawn', params)]);

  const retried = await daemon.client.sendRequest('session.spawn', params);
  const list = await daemon.client.sendRequest('session.list');

  expect(stub.countPlans()).toBe(2);
  expect(list['sessions']).toStrictEqual([getRecord(retried, 'session')]);
});

test('it answers outcome_unknown and keeps the process of a failed spawn whose provider cannot confirm the exit', async () => {
  const pids = createTempDir('atc-idempotency-pid-');
  const pidPipe = join(pids.path, 'child.pid');

  // The child ignores SIGHUP before it writes its pid, and the start fails
  // only once that pid is written, so the rollback's kill cannot end it.
  const stub = await createStubFailingAgentAdapter({
    firstPlan: {
      bin: 'bash',
      args: ['-c', `trap '' HUP; echo $$ > '${pidPipe}'; exec sleep 10`],
    },
    laterPlan: { bin: 'sleep', args: ['30'] },
    failedReads: 1,
    ready: { path: pidPipe, timeoutMs: 5000 },
  });

  const ctx = setupTest();

  const daemon = await ctx.startDaemon({
    prefix: 'atc-idempotency-',
    options: () => ({
      adapter: stub.adapter,

      // No forced kill to send, so the wait only has to run out.
      failedSpawnExitWaitMs: 100,
      targets: [
        {
          id: 'local',
          kind: 'no-forced-kill',
          options: {},
          identity: 'test:local',
          provider: createStubSoftKillProvider(),
        },
      ],
    }),
  });

  const spawned = daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    cols: 80,
    rows: 24,
    resume: 'agent-session-1',
    idempotencyKey: 'k-1',
  });

  await Promise.allSettled([spawned]);

  const pid = stub.getReadyPID();

  registerTestCleanup(() => {
    process.kill(pid, 'SIGKILL');
  });

  const store = await createStateStore(daemon.dbPath);

  registerTestCleanup(() => store.stop());

  const claim = await readOnlyEffectRef(store);

  expect(spawned).rejects.toMatchObject({
    code: 'outcome_unknown',
    data: { effectRef: claim },
  });

  expect(process.kill(pid, 0)).toBeTrue();
});

test('it answers outcome_unknown for a failed spawn whose killed process outlasts the exit wait it is given', async () => {
  const pids = createTempDir('atc-idempotency-pid-');
  const pidPipe = join(pids.path, 'child.pid');

  // The child takes a second to exit after SIGHUP, longer than the given wait and shorter than the default one. It ends by itself after the rollback's kill, so nothing outlives the test.
  const stub = await createStubFailingAgentAdapter({
    firstPlan: {
      bin: 'bash',
      args: [
        '-c',
        `trap 'sleep 1; exit 0' HUP; echo $$ > '${pidPipe}'; while :; do sleep 0.05; done`,
      ],
    },
    laterPlan: { bin: 'sleep', args: ['30'] },
    failedReads: 1,
    ready: { path: pidPipe, timeoutMs: 5000 },
  });

  const ctx = setupTest();

  const daemon = await ctx.startDaemon({
    prefix: 'atc-idempotency-',
    options: () => ({
      adapter: stub.adapter,
      failedSpawnExitWaitMs: 100,
      targets: [
        {
          id: 'local',
          kind: 'no-forced-kill',
          options: {},
          identity: 'test:local',
          provider: createStubSoftKillProvider(),
        },
      ],
    }),
  });

  const spawned = daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    cols: 80,
    rows: 24,
    resume: 'agent-session-1',
    idempotencyKey: 'k-1',
  });

  await Promise.allSettled([spawned]);

  expect(spawned).rejects.toMatchObject({ code: 'outcome_unknown' });
});

test('it keeps the key of a failed spawn whose provider cannot confirm the exit as outcome_unknown, so a retry spawns nothing', async () => {
  const pids = createTempDir('atc-idempotency-pid-');
  const pidPipe = join(pids.path, 'child.pid');

  // The child ignores SIGHUP before it writes its pid, and the start fails
  // only once that pid is written, so the rollback's kill cannot end it.
  const stub = await createStubFailingAgentAdapter({
    firstPlan: {
      bin: 'bash',
      args: ['-c', `trap '' HUP; echo $$ > '${pidPipe}'; exec sleep 10`],
    },
    laterPlan: { bin: 'sleep', args: ['30'] },
    failedReads: 1,
    ready: { path: pidPipe, timeoutMs: 5000 },
  });

  const ctx = setupTest();

  const daemon = await ctx.startDaemon({
    prefix: 'atc-idempotency-',
    options: () => ({
      adapter: stub.adapter,

      // With no forced kill to send, the wait only has to run out.
      failedSpawnExitWaitMs: 100,
      targets: [
        {
          id: 'local',
          kind: 'no-forced-kill',
          options: {},
          identity: 'test:local',
          provider: createStubSoftKillProvider(),
        },
      ],
    }),
  });

  const params = {
    cwd: daemon.directory,
    cols: 80,
    rows: 24,
    resume: 'agent-session-1',
    idempotencyKey: 'k-1',
  };

  await Promise.allSettled([daemon.client.sendRequest('session.spawn', params)]);

  const pid = stub.getReadyPID();

  registerTestCleanup(() => {
    process.kill(pid, 'SIGKILL');
  });

  const store = await createStateStore(daemon.dbPath);

  registerTestCleanup(() => store.stop());

  const claim = await readOnlyEffectRef(store);

  const retried = daemon.client.sendRequest('session.spawn', params);

  expect(retried).rejects.toMatchObject({
    code: 'outcome_unknown',
    data: { effectRef: claim },
  });

  expect(stub.countPlans()).toBe(1);
});

test('it keeps a failed spawn whose provider cannot confirm the exit listed and refuses its revive', async () => {
  const pids = createTempDir('atc-idempotency-pid-');
  const pidPipe = join(pids.path, 'child.pid');

  // The child ignores SIGHUP, so a kill sent on a failed start cannot end it.
  const stub = await createStubFailingAgentAdapter({
    firstPlan: {
      bin: 'bash',
      args: ['-c', `trap '' HUP; echo $$ > '${pidPipe}'; exec sleep 10`],
    },
    laterPlan: { bin: 'sleep', args: ['30'] },
    failedReads: 1,
    ready: { path: pidPipe, timeoutMs: 5000 },
  });

  const ctx = setupTest();

  const daemon = await ctx.startDaemon({
    prefix: 'atc-idempotency-',
    options: () => ({
      adapter: stub.adapter,

      // With no forced kill to send, the wait only has to run out.
      failedSpawnExitWaitMs: 100,
      targets: [
        {
          id: 'local',
          kind: 'no-forced-kill',
          options: {},
          identity: 'test:local',
          provider: createStubSoftKillProvider(),
        },
      ],
    }),
  });

  await Promise.allSettled([
    daemon.client.sendRequest('session.spawn', {
      cwd: daemon.directory,
      cols: 80,
      rows: 24,
      resume: 'agent-session-1',
      idempotencyKey: 'k-1',
    }),
  ]);

  const pid = stub.getReadyPID();

  registerTestCleanup(() => {
    process.kill(pid, 'SIGKILL');
  });

  const store = await createStateStore(daemon.dbPath);

  registerTestCleanup(() => store.stop());

  const claim = await readOnlyEffectRef(store);

  const adopted = daemon.client.sendRequest('session.adopt', {
    session: claim,
    cols: 80,
    rows: 24,
  });

  await Promise.allSettled([adopted]);

  const list = await daemon.client.sendRequest('session.list');

  expect(adopted).rejects.toMatchObject({ code: 'no_such_session' });
  expect(list['sessions']).toStrictEqual([expect.objectContaining({ id: claim })]);
});

test('it answers a failed spawn only once its killed process has exited', async () => {
  const pids = createTempDir('atc-idempotency-pid-');
  const pidPipe = join(pids.path, 'child.pid');

  // The child takes 300ms to exit after SIGHUP.
  const stub = await createStubFailingAgentAdapter({
    firstPlan: {
      bin: 'bash',
      args: [
        '-c',
        `trap 'sleep 0.3; exit 0' HUP; echo $$ > '${pidPipe}'; while :; do sleep 0.05; done`,
      ],
    },
    laterPlan: { bin: 'sleep', args: ['30'] },
    failedReads: 1,
    ready: { path: pidPipe, timeoutMs: 5000 },
  });

  const ctx = setupTest();

  const daemon = await ctx.startDaemon({
    prefix: 'atc-idempotency-',
    options: () => ({ adapter: stub.adapter }),
  });

  const spawned = daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    cols: 80,
    rows: 24,
    idempotencyKey: 'k-1',
  });

  await Promise.allSettled([spawned]);

  const pid = stub.getReadyPID();

  expect(spawned).rejects.toMatchObject({ code: 'internal' });
  expect(() => process.kill(pid, 0)).toThrowWithMessage(Error, /ESRCH/u);
});

test('it lets a retry spawn once after a failed spawn whose killed process took time to exit', async () => {
  const pids = createTempDir('atc-idempotency-pid-');
  const pidPipe = join(pids.path, 'child.pid');

  // The child takes 300ms to exit after SIGHUP.
  const stub = await createStubFailingAgentAdapter({
    firstPlan: {
      bin: 'bash',
      args: [
        '-c',
        `trap 'sleep 0.3; exit 0' HUP; echo $$ > '${pidPipe}'; while :; do sleep 0.05; done`,
      ],
    },
    laterPlan: { bin: 'sleep', args: ['30'] },
    failedReads: 1,
    ready: { path: pidPipe, timeoutMs: 5000 },
  });

  const ctx = setupTest();

  const daemon = await ctx.startDaemon({
    prefix: 'atc-idempotency-',
    options: () => ({ adapter: stub.adapter }),
  });

  const params = { cwd: daemon.directory, cols: 80, rows: 24, idempotencyKey: 'k-1' };

  await Promise.allSettled([daemon.client.sendRequest('session.spawn', params)]);

  const retried = await daemon.client.sendRequest('session.spawn', params);
  const list = await daemon.client.sendRequest('session.list');

  expect(stub.countPlans()).toBe(2);
  expect(list['sessions']).toStrictEqual([getRecord(retried, 'session')]);
});

test('it refuses to revive a failed spawn while its rollback waits for the killed process', async () => {
  const pids = createTempDir('atc-idempotency-pid-');
  const pidPipe = join(pids.path, 'child.pid');

  // The child takes 300ms to exit after SIGHUP.
  const stub = await createStubFailingAgentAdapter({
    firstPlan: {
      bin: 'bash',
      args: [
        '-c',
        `trap 'sleep 0.3; exit 0' HUP; echo $$ > '${pidPipe}'; while :; do sleep 0.05; done`,
      ],
    },
    laterPlan: { bin: 'sleep', args: ['30'] },
    failedReads: 1,
    ready: { path: pidPipe, timeoutMs: 5000 },
  });

  const ctx = setupTest();

  const daemon = await ctx.startDaemon({
    prefix: 'atc-idempotency-',
    options: () => ({ adapter: stub.adapter }),
  });

  const spawned = daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    cols: 80,
    rows: 24,
    resume: 'agent-session-1',
    idempotencyKey: 'k-1',
  });

  const listed = await waitFor(async () => {
    const list = await daemon.client.sendRequest('session.list');

    expect(list['sessions']).toHaveLength(1);

    return list;
  });

  const id = getRecord(getRecord(listed, 'sessions'), '0')['id'];

  const adopted = daemon.client.sendRequest('session.adopt', {
    session: id,
    cols: 80,
    rows: 24,
  });

  // The spawn settles only after its rollback, by which time the refused
  // revive has rejected, so both settle together and neither goes unhandled.
  await Promise.allSettled([adopted, spawned]);

  expect(adopted).rejects.toMatchObject({ code: 'no_such_session' });
});

test('it leaves no session behind from a failed spawn whose revive was refused during its rollback', async () => {
  const pids = createTempDir('atc-idempotency-pid-');
  const pidPipe = join(pids.path, 'child.pid');

  // The child takes 300ms to exit after SIGHUP.
  const stub = await createStubFailingAgentAdapter({
    firstPlan: {
      bin: 'bash',
      args: [
        '-c',
        `trap 'sleep 0.3; exit 0' HUP; echo $$ > '${pidPipe}'; while :; do sleep 0.05; done`,
      ],
    },
    laterPlan: { bin: 'sleep', args: ['30'] },
    failedReads: 1,
    ready: { path: pidPipe, timeoutMs: 5000 },
  });

  const ctx = setupTest();

  const daemon = await ctx.startDaemon({
    prefix: 'atc-idempotency-',
    options: () => ({ adapter: stub.adapter }),
  });

  const spawned = daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    cols: 80,
    rows: 24,
    resume: 'agent-session-1',
    idempotencyKey: 'k-1',
  });

  const listed = await waitFor(async () => {
    const list = await daemon.client.sendRequest('session.list');

    expect(list['sessions']).toHaveLength(1);

    return list;
  });

  const id = getRecord(getRecord(listed, 'sessions'), '0')['id'];

  await Promise.allSettled([
    daemon.client.sendRequest('session.adopt', {
      session: id,
      cols: 80,
      rows: 24,
    }),
  ]);

  await Promise.allSettled([spawned]);

  const list = await daemon.client.sendRequest('session.list');

  expect(spawned).rejects.toMatchObject({ code: 'internal' });
  expect(stub.countPlans()).toBe(1);
  expect(list['sessions']).toStrictEqual([]);
});
