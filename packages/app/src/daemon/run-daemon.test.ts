import { expect, mock, onTestFinished, test } from 'bun:test';
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { chmod, mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { LOCAL_TARGET, buildDaemonStatePaths, parseConfig } from '@atc/config';
import { buildMockAgentEntry } from '@atc/config/test-utils/build-mock-agent-entry';
import { getAgentEntry } from '@atc/config/test-utils/get-agent-entry';
import { buildStubClock } from '@atc/core/test-utils/build-stub-clock';
import { buildStubTimeoutScheduler } from '@atc/core/test-utils/build-stub-timeout-scheduler';
import { createGitFixture } from '@atc/core/test-utils/create-git-fixture';
import { getRecord } from '@atc/core/test-utils/get-record';
import { getString } from '@atc/core/test-utils/get-string';
import type { RestoreSettled } from '@atc/daemon';
import { buildStubHarnessAdapter } from '@atc/daemon/test-utils/build-stub-harness-adapter';
import { buildStubHeadlessRunner } from '@atc/daemon/test-utils/build-stub-headless-runner';
import type { StubMemoryHarness } from '@atc/daemon/test-utils/build-stub-memory-provider';
import { buildStubTargets } from '@atc/daemon/test-utils/build-stub-targets';
import { createStubFailingAgentAdapter } from '@atc/daemon/test-utils/create-stub-failing-agent-adapter';
import { startGitHTTPServer } from '@atc/daemon/test-utils/start-git-http-server';
import { startStubTap } from '@atc/daemon/test-utils/start-stub-tap';
import type { TestDaemonConfig } from '@atc/daemon/test-utils/start-test-daemon';
import { createStubExecutionProvider } from '@atc/execution-local/test-utils/create-stub-execution-provider';
import { createStubSoftKillProvider } from '@atc/execution-local/test-utils/create-stub-soft-kill-provider';
import { createClaudeAdapter } from '@atc/harness-claude';
import { createGrokAdapter } from '@atc/harness-grok';
import { buildMockAgentAdapter } from '@atc/plugin-api/test-utils/build-mock-agent-adapter';
import { buildMockAgentProfile } from '@atc/plugin-api/test-utils/build-mock-agent-profile';
import { buildMockHostServices } from '@atc/plugin-api/test-utils/build-mock-host-services';
import { openRawDaemonClient as openDaemonClient } from '@atc/protocol/test-utils/open-raw-daemon-client';
import { spawnNamedSession } from '@atc/protocol/test-utils/spawn-named-session';
import { subscribeToSocketLines } from '@atc/protocol/test-utils/subscribe-to-socket-lines';
import { waitForEvent } from '@atc/protocol/test-utils/wait-for-event';
import { decodeMessage } from '@atc/protocol/wire';
import { createStateStore } from '@atc/store';
import { buildMockFleetEntry } from '@atc/store/test-utils/build-mock-fleet-entry';
import { createMigratedStateDB } from '@atc/store/test-utils/create-migrated-state-db';
import { readOnlyEffectRef } from '@atc/store/test-utils/read-only-effect-ref';
import { toAgentSessionID, toMessageID, toSessionID } from '@atcx/contract';
import type { DaemonEvent } from '@atcx/contract';
import { AtcError } from '@atcx/contract/light';
import { registerTestCleanup, updateEnv, waitFor } from '@zgeoff/testing';
import { createTempDir } from '@zgeoff/testing/fs';
import { SHIPPED_HARNESS_PLUGINS } from '../plugins/shipped-harness-plugins';
import { startStubAgentDaemon } from '../test-utils/start-stub-agent-daemon';
import { startTestDaemon } from '../test-utils/start-test-daemon';

interface NoticeDaemonConfig {
  readonly planSpawn?: () => { readonly bin: string; readonly args: string[] };
  readonly restoreFleetOnRestart?: boolean;
}

function setupTest() {
  const harnesses: StubMemoryHarness[] = [];

  return {
    harnesses,
    buildTargets: () =>
      buildStubTargets([LOCAL_TARGET], {
        spawned: [],
        onStart: (harness) => {
          harnesses.push(harness);
        },
      }),
    startStubDaemon: () => startStubAgentDaemon(),
    startGrokStubDaemon: () =>
      startStubAgentDaemon({
        agents: (bins) => ({ claude: { bin: bins.claude }, grok: { bin: bins.grok } }),
      }),
    startDaemon: <const Config extends TestDaemonConfig>(config: Config) =>
      startTestDaemon<Config>({ prefix: 'atc-daemon-', ...config }),
    startNoticeDaemon: async (config: NoticeDaemonConfig = {}) => {
      const claude = createClaudeAdapter(
        buildMockAgentEntry({ id: 'claude' }),
        { authProfiles: new Map() },
        buildMockHostServices(),
      );

      const noteIgnored = mock();

      const daemon = await startTestDaemon({
        options: () => ({
          adapter: buildMockAgentAdapter({
            takesMessages: true,
            planSpawn: config.planSpawn ?? (() => ({ bin: 'sleep', args: ['30'] })),
            planHookEvents: (hook) => claude.planHookEvents(hook),
          }),
          onNoteIgnored: noteIgnored,
          restoreFleetOnRestart: config.restoreFleetOnRestart === true,

          // The stand-in never reports its boot, so a short cap keeps the restore from holding
          // each session up.
          restoreBootTimeoutMs: 10,
        }),
      });

      const send = (method: string, params?: Readonly<Record<string, unknown>>) =>
        daemon.client.sendRequest(method, params);

      const sender = await spawnNamedSession(send, 'sender', daemon.directory);
      const recipient = await spawnNamedSession(send, 'recipient', daemon.directory);

      // The handshake holds the sender's id, as an `atc mcp` started in that session sends it.
      const inside = await daemon.openClient({ session: sender });

      return { daemon, sender, recipient, inside, noteIgnored };
    },
    startHeadlessDaemon: async () => {
      const headless = buildStubHeadlessRunner();
      const scheduler = buildStubTimeoutScheduler();

      const git = await createGitFixture({ prefix: 'atc-headless-workspace-' });

      const server = startGitHTTPServer(git.directory, git.env);

      const daemon = await startTestDaemon({
        prefix: 'atc-headless-',
        options: () => ({
          adapter: buildMockAgentAdapter({ headlessRunner: headless.runner }),
          gitTransports: ['https', 'ssh', 'http', 'file'],
          gitCredentials: new Map([['ATC_TEST_WORKSPACE_CRED', [new URL(server.url).host]]]),
          scheduleEjectSettle: scheduler.schedule,
        }),
      });

      const spawnTerminal = async () => {
        const spawned = await daemon.client.sendRequest('session.spawn', {
          cwd: daemon.directory,
          name: 'handoff',
          resume: 'sess-123',
          cols: 80,
          rows: 24,
        });

        return toSessionID(String(getRecord(spawned, 'session')['id']));
      };

      return {
        daemon,
        runs: headless.runs,
        waitForRun: headless.waitForRun,
        scheduler,
        spawnTerminal,
        upstreamURL: `${server.url}upstream.git`,
      };
    },
    startPluginDirsDaemon: (config: { readonly isConfigured?: boolean } = {}) => {
      const headless = buildStubHeadlessRunner();
      const scheduler = buildStubTimeoutScheduler();
      const home = createTempDir('atc-headless-home-');
      const folderName = config.isConfigured === true ? 'shared' : 'band';
      const folder = join(home.path, 'plugins', folderName);

      mkdirSync(folder, { recursive: true });

      const pluginDirs = {
        supported: true,
        values: null,
        examples: [],
        default: null,
        backendEffect: 'applied',
        note: null,
      } as const;

      return startTestDaemon({
        prefix: 'atc-headless-',
        options: () => ({
          adapter: buildMockAgentAdapter({
            headlessRunner: headless.runner,
            profile: buildMockAgentProfile({
              label: 'Claude',
              kind: 'claude',
              bin: 'sh',
              spawnOptions: { pluginDirs },
              ...(config.isConfigured === true ? { pluginDirs: [folder] } : {}),
            }),
          }),
          homeDir: home.path,
          scheduleEjectSettle: scheduler.schedule,
        }),
      }).then((daemon) => ({ daemon, headless, scheduler, folder, home: home.path }));
    },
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

test('it answers daemon.hello with the build and the id of the daemon it started', async () => {
  const ctx = setupTest();

  const stubbed = await ctx.startStubDaemon();
  const client = await openDaemonClient(stubbed.daemon.socketPath);

  onTestFinished(() => {
    client.stop();
  });

  const ok = await client.sendHello('atc/test-build');

  expect(ok).toStrictEqual({
    daemon: stubbed.daemon.build,
    daemonID: expect.stringMatching(/^[\da-f-]{36}$/u),
    limits: { maxLine: 1_048_576, maxChunk: 65_536 },
    idempotency: { completedRetentionMs: 86_400_000 },
    lastUsedAgent: 'claude',
    peerSession: null,
    features: [
      'events.read.from-start',
      'daemon.hello.viewer',
      'session.forget.workspace',
      'session.host',
      'full-replay',
    ],
  });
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

test('it lists a session the fleet restore has not reached yet as waiting to restore', async () => {
  const ctx = setupTest();

  const daemon = await startTestDaemon({
    options: async (paths) => {
      createMigratedStateDB(paths.dbPath);

      const seed = await createStateStore(paths.dbPath);

      const stopSeed = registerTestCleanup(() => seed.stop());

      await seed.writeFleet([
        buildMockFleetEntry({ sessionID: toSessionID('s-agent-a'), cwd: paths.directory }),
        buildMockFleetEntry({
          sessionID: toSessionID('s-agent-b'),
          name: 'b',
          cwd: paths.directory,
        }),
      ]);

      await stopSeed();

      return {
        adapter: buildStubHarnessAdapter({ takesMessages: true }),
        targets: ctx.buildTargets(),
      };
    },
  });

  await daemon.client.sendRequest('fleet.restore', { cols: 80, rows: 24 });

  const listed = await daemon.client.sendRequest('session.list');

  expect(listed['sessions']).toPartiallyContain({
    id: 's-agent-b',
    name: 'b',
    lastMsg: 'waiting to restore',
  });
});

test('it queues a message for a session that waits for its restore boot after a restart', async () => {
  const ctx = setupTest();
  const clock = buildStubClock(0);

  const daemon = await startTestDaemon({
    options: async (paths) => {
      createMigratedStateDB(paths.dbPath);

      const seed = await createStateStore(paths.dbPath);

      const stopSeed = registerTestCleanup(() => seed.stop());

      await seed.writeFleet([
        buildMockFleetEntry({ sessionID: toSessionID('s-agent-a'), cwd: paths.directory }),
        buildMockFleetEntry({ sessionID: toSessionID('s-agent-b'), cwd: paths.directory }),
        buildMockFleetEntry({ sessionID: toSessionID('s-agent-c'), cwd: paths.directory }),
      ]);

      await stopSeed();

      // The stand-in agent never reports it booted, so each later session waits out the boot
      // timeout of the one before it on the stub clock.
      return {
        adapter: buildStubHarnessAdapter({ takesMessages: true }),
        targets: ctx.buildTargets(),
        restoreFleetOnRestart: true,
        restoreBootTimeoutMs: 10,
        clock,
      };
    },
  });

  await waitFor(() => {
    expect(clock.collectPending()).toStrictEqual([10]);
  });

  const ok = await daemon.client.sendRequest('session.message', {
    session: 's-agent-c',
    text: 'hello',
  });

  expect(ok).toStrictEqual({ message: expect.stringMatching(/^m-/u), status: 'queued' });
});

test('it hands a message queued during the restore to the session tap that attaches after its boot', async () => {
  const ctx = setupTest();
  const clock = buildStubClock(0);
  const settles: RestoreSettled[] = [];

  const daemon = await startTestDaemon({
    options: async (paths) => {
      createMigratedStateDB(paths.dbPath);

      const seed = await createStateStore(paths.dbPath);

      const stopSeed = registerTestCleanup(() => seed.stop());

      await seed.writeFleet([
        buildMockFleetEntry({ sessionID: toSessionID('s-agent-a'), cwd: paths.directory }),
        buildMockFleetEntry({ sessionID: toSessionID('s-agent-b'), cwd: paths.directory }),
        buildMockFleetEntry({ sessionID: toSessionID('s-agent-c'), cwd: paths.directory }),
      ]);

      await stopSeed();

      // The stand-in agent never reports it booted, so each later session waits out the boot cap
      // of the one before it on the stub clock.
      return {
        adapter: buildStubHarnessAdapter({ takesMessages: true }),
        targets: ctx.buildTargets(),
        restoreFleetOnRestart: true,
        restoreBootTimeoutMs: 10,
        clock,
        onRestoreSettled: (settled) => {
          settles.push(settled);
        },
      };
    },
  });

  const tap = await daemon.openClient();

  await waitFor(() => {
    expect(clock.collectPending()).toStrictEqual([10]);
  });

  const sent = await daemon.client.sendRequest('session.message', {
    session: 's-agent-c',
    text: 'hello',
  });

  clock.advance(10);

  await waitFor(() => {
    expect(clock.collectPending()).toStrictEqual([10]);
  });

  clock.advance(10);

  await waitFor(() => {
    expect(settles).toStrictEqual([{ restored: 3, outcome: 'finished' }]);
  });

  const inbox = await startStubTap(tap, 's-agent-c');

  await waitFor(() => {
    expect<unknown[]>(inbox.messages).toStrictEqual([
      {
        ev: 'InboxMessage',
        sessionID: 's-agent-c',
        message: getString(sent, 'message'),
        from: 'owner',
        sender: { kind: 'owner', name: 'owner' },
        text: 'hello',
        sentAt: expect.any(Number),
      },
    ]);
  });
});

test('it drains a backlog larger than the outbound queue without dropping the tap', async () => {
  const ctx = setupTest();

  const daemon = await startTestDaemon({
    options: () => ({
      adapter: buildStubHarnessAdapter({ takesMessages: true }),
      targets: ctx.buildTargets(),
      queueBytes: 4096,
    }),
  });

  const id = await spawnNamedSession(
    (method, params) => daemon.client.sendRequest(method, params),
    'one',
    daemon.directory,
  );

  const sent: string[] = [];

  for (let index = 0; index < 12; index++) {
    const ok = await daemon.client.sendRequest('session.message', {
      session: id,
      text: `${index}`.padEnd(1500, 'x'),
    });

    sent.push(getString(ok, 'message'));
  }

  const tapClient = await daemon.openClient();
  const tap = await startStubTap(tapClient, id);

  await waitFor(() => {
    expect(tap.messages.map((event) => event.message)).toStrictEqual(sent);
  });
});

test('it broadcasts SessionMessage on the events socket', async () => {
  const ctx = setupTest();

  const daemon = await startTestDaemon({
    options: () => ({
      adapter: buildStubHarnessAdapter({ takesMessages: true }),
      targets: ctx.buildTargets(),
    }),
  });

  const subscriber = await subscribeToSocketLines(daemon.eventsSocketPath);

  const id = await spawnNamedSession(
    (method, params) => daemon.client.sendRequest(method, params),
    'one',
    daemon.directory,
  );

  const sent = await daemon.client.sendRequest('session.message', { session: id, text: 'hello' });

  const line = await waitFor(() => {
    const found = subscriber.lines.find((candidate) => candidate.includes('"ev":"SessionMessage"'));

    expect(found).toBeString();

    return String(found);
  });

  expect(decodeMessage(line)).toStrictEqual({
    kind: 'event',
    message: {
      version: expect.any(Number),
      ev: 'SessionMessage',
      sessionID: id,
      message: getString(sent, 'message'),
      status: 'queued',
      from: 'owner',
      sender: { kind: 'owner', name: 'owner' },
      textPreview: 'hello',
      sentAt: expect.any(Number),
    },
  });
});

test('it runs SessionMessage hooks with the event on stdin', async () => {
  const ctx = setupTest();

  const daemon = await startTestDaemon({
    options: (paths) => ({
      adapter: buildStubHarnessAdapter({ takesMessages: true }),
      targets: ctx.buildTargets(),
      hooks: {
        SessionMessage: [{ command: `cat >> '${join(paths.directory, 'hooks.log')}'` }],
        SessionNote: [{ command: `cat >> '${join(paths.directory, 'hooks.log')}'` }],
      },
    }),
  });

  const id = await spawnNamedSession(
    (method, params) => daemon.client.sendRequest(method, params),
    'one',
    daemon.directory,
  );

  const sent = await daemon.client.sendRequest('session.message', { session: id, text: 'hello' });

  const logged = await waitFor(() => {
    const text = readFileSync(join(daemon.directory, 'hooks.log'), 'utf8');

    expect(text).toEndWith('\n');

    return text;
  });

  expect(decodeMessage(logged)).toStrictEqual({
    kind: 'event',
    message: {
      version: expect.any(Number),
      ev: 'SessionMessage',
      sessionID: id,
      message: getString(sent, 'message'),
      status: 'queued',
      from: 'owner',
      sender: { kind: 'owner', name: 'owner' },
      textPreview: 'hello',
      sentAt: expect.any(Number),
    },
  });
});

test('it broadcasts SessionNote on the events socket', async () => {
  const ctx = setupTest();

  const daemon = await startTestDaemon({
    options: () => ({
      adapter: buildStubHarnessAdapter({ takesMessages: true }),
      targets: ctx.buildTargets(),
    }),
  });

  const subscriber = await subscribeToSocketLines(daemon.eventsSocketPath);

  const id = await spawnNamedSession(
    (method, params) => daemon.client.sendRequest(method, params),
    'one',
    daemon.directory,
  );

  await daemon.sendHookLines({
    atcId: id,
    event: 'Note',
    payload: { kind: 'note', label: 'progress', text: 'halfway' },
  });

  const line = await waitFor(() => {
    const found = subscriber.lines.find((candidate) => candidate.includes('"ev":"SessionNote"'));

    expect(found).toBeString();

    return String(found);
  });

  expect(decodeMessage(line)).toStrictEqual({
    kind: 'event',
    message: {
      version: expect.any(Number),
      ev: 'SessionNote',
      sessionID: id,
      kind: 'progress',
      text: 'halfway',
      sentAt: expect.any(Number),
    },
  });
});

test('it runs SessionNote hooks with the event on stdin', async () => {
  const ctx = setupTest();

  const daemon = await startTestDaemon({
    options: (paths) => ({
      adapter: buildStubHarnessAdapter({ takesMessages: true }),
      targets: ctx.buildTargets(),
      hooks: {
        SessionMessage: [{ command: `cat >> '${join(paths.directory, 'hooks.log')}'` }],
        SessionNote: [{ command: `cat >> '${join(paths.directory, 'hooks.log')}'` }],
      },
    }),
  });

  const id = await spawnNamedSession(
    (method, params) => daemon.client.sendRequest(method, params),
    'one',
    daemon.directory,
  );

  await daemon.sendHookLines({
    atcId: id,
    event: 'Note',
    payload: { kind: 'note', label: 'decision', text: 'pick one' },
  });

  const logged = await waitFor(() => {
    const text = readFileSync(join(daemon.directory, 'hooks.log'), 'utf8');

    expect(text).toEndWith('\n');

    return text;
  });

  expect(decodeMessage(logged)).toStrictEqual({
    kind: 'event',
    message: {
      version: expect.any(Number),
      ev: 'SessionNote',
      sessionID: id,
      kind: 'decision',
      text: 'pick one',
      sentAt: expect.any(Number),
    },
  });
});

test('it keeps InboxMessage off every connection but the tap', async () => {
  const ctx = setupTest();

  const daemon = await startTestDaemon({
    options: () => ({
      adapter: buildStubHarnessAdapter({ takesMessages: true }),
      targets: ctx.buildTargets(),
    }),
  });

  const tap = await daemon.openClient();

  const tapEvents: DaemonEvent[] = [];

  tap.onEvent = (event) => {
    tapEvents.push(event);
  };

  const subscriber = await subscribeToSocketLines(daemon.eventsSocketPath);

  const id = await spawnNamedSession(
    (method, params) => daemon.client.sendRequest(method, params),
    'one',
    daemon.directory,
  );

  await tap.sendRequest('session.tap', { session: id });
  await daemon.client.sendRequest('session.message', { session: id, text: 'hello' });

  await waitFor(() => {
    expect(tapEvents).toPartiallyContain({ ev: 'InboxMessage' });
  });

  // The daemon answers one connection's requests in order, so this answer follows every
  // broadcast made earlier.
  await daemon.client.sendRequest('daemon.ping');

  expect(daemon.events.map((daemonEvent) => daemonEvent.ev)).not.toContain('InboxMessage');
  expect(subscriber.lines.join('\n')).not.toInclude('InboxMessage');
});

test('it keeps InboxNotice off every connection but the sending session tap', async () => {
  const ctx = setupTest();

  const notice = await ctx.startNoticeDaemon();
  const tapClient = await notice.daemon.openClient();
  const tap = await startStubTap(tapClient, notice.sender, { notices: true });
  const bystander = await notice.daemon.openClient();

  const bystanderEvents: DaemonEvent[] = [];

  bystander.onEvent = (event) => {
    bystanderEvents.push(event);
  };

  const subscriber = await subscribeToSocketLines(notice.daemon.eventsSocketPath);

  const sent = await notice.inside.sendRequest('session.message', {
    session: notice.recipient,
    text: 'tag the release',
  });

  await notice.daemon.sendHookLines({
    atcId: notice.recipient,
    event: 'Note',
    payload: { kind: 'answered', message: sent['message'], answer: 'tagged v9.9.9 quietly' },
  });

  await waitFor(() => {
    expect(tap.notices).toPartiallyContain({
      ev: 'InboxNotice',
      message: getString(sent, 'message'),
      answer: 'tagged v9.9.9 quietly',
    });
  });

  // The daemon answers one connection's requests in order, so this answer follows every
  // broadcast made earlier.
  await bystander.sendRequest('daemon.ping');

  expect(bystanderEvents.map((daemonEvent) => daemonEvent.ev)).not.toContain('InboxNotice');
  expect(notice.daemon.events.map((daemonEvent) => daemonEvent.ev)).not.toContain('InboxNotice');
  expect(subscriber.lines.join('\n')).not.toInclude('InboxNotice');
});

test('it ends the tap subscription when its session is removed', async () => {
  const ctx = setupTest();

  const daemon = await startTestDaemon({
    options: () => ({
      adapter: buildStubHarnessAdapter({ takesMessages: true }),
      targets: ctx.buildTargets(),
    }),
  });

  const tap = await daemon.openClient();

  const tapEvents: DaemonEvent[] = [];

  tap.onEvent = (event) => {
    tapEvents.push(event);
  };

  const id = await spawnNamedSession(
    (method, params) => daemon.client.sendRequest(method, params),
    'one',
    daemon.directory,
  );

  await tap.sendRequest('session.tap', { session: id });
  await daemon.client.sendRequest('session.kill', { session: id });
  await daemon.client.sendRequest('session.kill', { session: id });

  await waitFor(() => {
    expect(tapEvents.filter((tapEvent) => tapEvent.ev === 'InboxClosed')).toStrictEqual([
      { ev: 'InboxClosed', sessionID: id, reason: 'removed' },
    ]);
  });
});

test('it gates a revived session on its own tap, not the tap its previous process attached', async () => {
  const ctx = setupTest();

  const daemon = await startTestDaemon({
    options: () => ({
      adapter: buildStubHarnessAdapter({
        takesMessages: true,
        hooks: {
          SessionStart: [{ kind: 'started', agentSessionID: toAgentSessionID('agent-1') }],
        },
      }),
      targets: ctx.buildTargets(),
      tapGraceMs: 0,
    }),
  });

  const id = await spawnNamedSession(
    (method, params) => daemon.client.sendRequest(method, params),
    'one',
    daemon.directory,
  );

  await daemon.sendHookLines({
    atcId: id,
    event: 'SessionStart',
    payload: { session_id: 'agent-1' },
  });

  await waitFor(async () => {
    const listed = await daemon.client.sendRequest('session.list');

    expect(listed['sessions']).toPartiallyContain({ id, agentSessionID: 'agent-1' });
  });

  const tap = await daemon.openClient();

  await tap.sendRequest('session.tap', { session: id });

  ctx.harnesses[0]?.emitExit({ exitCode: 0 });

  await waitFor(async () => {
    const listed = await daemon.client.sendRequest('session.list');

    expect(listed['sessions']).toPartiallyContain({ id, alive: false });
  });

  await daemon.client.sendRequest('fleet.restore', { cols: 80, rows: 24 });

  await daemon.sendHookLines({
    atcId: id,
    event: 'SessionStart',
    payload: { session_id: 'agent-1' },
  });

  await waitFor(async () => {
    const listed = await daemon.client.sendRequest('session.list');

    expect(listed['sessions']).toPartiallyContain({ id, alive: true, lastMsg: 'revived' });
  });

  expect(
    daemon.client.sendRequest('session.message', { session: id, text: 'hello' }),
  ).rejects.toMatchObject({ code: 'unsupported' });
});

test('it queues a message to a revived session before it reports SessionStart again', async () => {
  const ctx = setupTest();

  const daemon = await startTestDaemon({
    options: () => ({
      adapter: buildStubHarnessAdapter({
        takesMessages: true,
        hooks: {
          SessionStart: [{ kind: 'started', agentSessionID: toAgentSessionID('agent-1') }],
        },
      }),
      targets: ctx.buildTargets(),
      tapGraceMs: 0,
    }),
  });

  const id = await spawnNamedSession(
    (method, params) => daemon.client.sendRequest(method, params),
    'one',
    daemon.directory,
  );

  await daemon.sendHookLines({
    atcId: id,
    event: 'SessionStart',
    payload: { session_id: 'agent-1' },
  });

  await waitFor(async () => {
    const listed = await daemon.client.sendRequest('session.list');

    expect(listed['sessions']).toPartiallyContain({ id, agentSessionID: 'agent-1' });
  });

  ctx.harnesses[0]?.emitExit({ exitCode: 0 });

  await waitFor(async () => {
    const listed = await daemon.client.sendRequest('session.list');

    expect(listed['sessions']).toPartiallyContain({ id, alive: false });
  });

  await daemon.client.sendRequest('fleet.restore', { cols: 80, rows: 24 });

  const ok = await daemon.client.sendRequest('session.message', { session: id, text: 'hello' });

  expect(ok).toStrictEqual({ message: expect.stringMatching(/^m-/u), status: 'queued' });
});

test('it marks a delivered message unanswered as session_ended when the process exits', async () => {
  const ctx = setupTest();

  const daemon = await startTestDaemon({
    options: () => ({
      adapter: buildStubHarnessAdapter({ takesMessages: true }),
      targets: ctx.buildTargets(),
    }),
  });

  const tap = await daemon.openClient();

  const id = await spawnNamedSession(
    (method, params) => daemon.client.sendRequest(method, params),
    'one',
    daemon.directory,
  );

  const sent = await daemon.client.sendRequest('session.message', { session: id, text: 'hello' });

  await tap.sendRequest('session.tap', { session: id });
  await tap.sendRequest('message.ack', { session: id, message: sent['message'] });

  ctx.harnesses[0]?.emitExit({ exitCode: 0 });

  await waitFor(() => {
    expect<unknown[]>(daemon.events).toContainEqual({
      ev: 'SessionMessage',
      sessionID: id,
      message: getString(sent, 'message'),
      status: 'unanswered',
      from: 'owner',
      sender: { kind: 'owner', name: 'owner' },
      textPreview: 'hello',
      sentAt: expect.any(Number),
      deliveredAt: expect.any(Number),
      unansweredAt: expect.any(Number),
      unansweredReason: 'session_ended',
    });
  });
});

test('it marks a delivered message unanswered as session_ended when the session is killed', async () => {
  const ctx = setupTest();

  const daemon = await startTestDaemon({
    options: () => ({
      adapter: buildStubHarnessAdapter({ takesMessages: true }),
      targets: ctx.buildTargets(),
    }),
  });

  const tap = await daemon.openClient();

  const id = await spawnNamedSession(
    (method, params) => daemon.client.sendRequest(method, params),
    'one',
    daemon.directory,
  );

  const sent = await daemon.client.sendRequest('session.message', { session: id, text: 'hello' });

  await tap.sendRequest('session.tap', { session: id });
  await tap.sendRequest('message.ack', { session: id, message: sent['message'] });
  await daemon.client.sendRequest('session.kill', { session: id });

  const got = await waitFor(async () => {
    const read = await daemon.client.sendRequest('message.get', { message: sent['message'] });

    expect(read['status']).toBe('unanswered');

    return read;
  });

  expect(got['unansweredReason']).toBe('session_ended');
});

test('it marks a delivered message unanswered as session_ended when the daemon restarts without a restore', async () => {
  const ctx = setupTest();

  const daemon = await startTestDaemon({
    options: () => ({
      adapter: buildStubHarnessAdapter({ takesMessages: true }),
      targets: ctx.buildTargets(),
    }),
  });

  const tap = await daemon.openClient();

  const id = await spawnNamedSession(
    (method, params) => daemon.client.sendRequest(method, params),
    'one',
    daemon.directory,
  );

  const sent = await daemon.client.sendRequest('session.message', { session: id, text: 'hello' });

  await tap.sendRequest('session.tap', { session: id });
  await tap.sendRequest('message.ack', { session: id, message: sent['message'] });
  await daemon.restart();

  const read = await daemon.client.sendRequest('message.get', { message: sent['message'] });

  expect(read).toMatchObject({ status: 'unanswered', unansweredReason: 'session_ended' });
});

test('it marks a queued message unanswered as session_ended when the session is removed', async () => {
  const ctx = setupTest();

  const daemon = await startTestDaemon({
    options: () => ({
      adapter: buildStubHarnessAdapter({ takesMessages: true }),
      targets: ctx.buildTargets(),
    }),
  });

  const id = await spawnNamedSession(
    (method, params) => daemon.client.sendRequest(method, params),
    'one',
    daemon.directory,
  );

  const sent = await daemon.client.sendRequest('session.message', { session: id, text: 'hello' });

  // The first kill leaves an exited entry, whose next process could still take the message; the
  // second removes it.
  await daemon.client.sendRequest('session.kill', { session: id });

  const stopped = await daemon.client.sendRequest('message.get', { message: sent['message'] });

  expect(stopped['status']).toBe('queued');

  await daemon.client.sendRequest('session.kill', { session: id });

  await waitFor(async () => {
    const read = await daemon.client.sendRequest('message.get', { message: sent['message'] });

    expect(read).toMatchObject({ status: 'unanswered', unansweredReason: 'session_ended' });
  });
});

test('it keeps a delivered message delivered when another session of the same agent session ends', async () => {
  const ctx = setupTest();

  const daemon = await startTestDaemon({
    options: () => ({
      adapter: buildStubHarnessAdapter({ takesMessages: true }),
      targets: ctx.buildTargets(),
    }),
  });

  const tap = await daemon.openClient();

  const first = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    name: 'first',
    resume: 'agent-1',
    cols: 80,
    rows: 24,
  });

  const second = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    name: 'second',
    resume: 'agent-1',
    cols: 80,
    rows: 24,
  });

  const firstID = getRecord(first, 'session')['id'];
  const secondID = getRecord(second, 'session')['id'];

  const sent = await daemon.client.sendRequest('session.message', {
    session: secondID,
    text: 'hello',
  });

  await tap.sendRequest('session.tap', { session: secondID });
  await tap.sendRequest('message.ack', { session: secondID, message: sent['message'] });
  await daemon.client.sendRequest('session.kill', { session: firstID });
  await daemon.client.sendRequest('session.kill', { session: firstID });

  await waitFor(async () => {
    const listed = await daemon.client.sendRequest('session.list');

    expect(listed['sessions']).not.toPartiallyContain({ id: firstID });
  });

  const read = await daemon.client.sendRequest('message.get', { message: sent['message'] });

  expect(read['status']).toBe('delivered');
});

test('it marks a message unanswered as session_ended when its tap acks it after the process exited', async () => {
  const ctx = setupTest();

  const daemon = await startTestDaemon({
    options: () => ({
      adapter: buildStubHarnessAdapter({ takesMessages: true }),
      targets: ctx.buildTargets(),
    }),
  });

  const tap = await daemon.openClient();

  const id = await spawnNamedSession(
    (method, params) => daemon.client.sendRequest(method, params),
    'one',
    daemon.directory,
  );

  const sent = await daemon.client.sendRequest('session.message', { session: id, text: 'hello' });

  await tap.sendRequest('session.tap', { session: id });

  ctx.harnesses[0]?.emitExit({ exitCode: 0 });

  await waitFor(async () => {
    const listed = await daemon.client.sendRequest('session.list');

    expect(listed['sessions']).toPartiallyContain({ id, alive: false });
  });

  const acked = await tap.sendRequest('message.ack', { session: id, message: sent['message'] });

  expect(acked).toStrictEqual({ message: sent['message'], status: 'unanswered' });
});

test('it keeps a queued message queued when the process exits', async () => {
  const ctx = setupTest();

  const daemon = await startTestDaemon({
    options: () => ({
      adapter: buildStubHarnessAdapter({ takesMessages: true }),
      targets: ctx.buildTargets(),
    }),
  });

  const id = await spawnNamedSession(
    (method, params) => daemon.client.sendRequest(method, params),
    'one',
    daemon.directory,
  );

  const sent = await daemon.client.sendRequest('session.message', { session: id, text: 'hello' });

  ctx.harnesses[0]?.emitExit({ exitCode: 0 });

  await waitFor(async () => {
    const listed = await daemon.client.sendRequest('session.list');

    expect(listed['sessions']).toPartiallyContain({ id, alive: false });
  });

  const read = await daemon.client.sendRequest('message.get', { message: sent['message'] });

  expect(read['status']).toBe('queued');
});

test('it hands the sending session an unanswered notice when the recipient session ends', async () => {
  const ctx = setupTest();

  const daemon = await startTestDaemon({
    options: () => ({
      adapter: buildStubHarnessAdapter({ takesMessages: true }),
      targets: ctx.buildTargets(),
    }),
  });

  const send = (method: string, params?: Readonly<Record<string, unknown>>) =>
    daemon.client.sendRequest(method, params);

  const sender = await spawnNamedSession(send, 'sender', daemon.directory);
  const recipient = await spawnNamedSession(send, 'recipient', daemon.directory);

  // The handshake holds the sender's id, as an `atc mcp` started in that session sends it.
  const inside = await daemon.openClient({ session: sender });
  const tapClient = await daemon.openClient();
  const tap = await startStubTap(tapClient, sender, { notices: true });
  const recipientTap = await daemon.openClient();

  const sent = await inside.sendRequest('session.message', {
    session: recipient,
    text: 'write the release notes',
  });

  await recipientTap.sendRequest('session.tap', { session: recipient });
  await recipientTap.sendRequest('message.ack', { session: recipient, message: sent['message'] });

  ctx.harnesses[1]?.emitExit({ exitCode: 0 });

  await waitFor(() => {
    expect<unknown[]>(tap.notices).toStrictEqual([
      {
        ev: 'InboxNotice',
        sessionID: sender,
        message: getString(sent, 'message'),
        from: recipient,
        status: 'unanswered',
        reason: 'session_ended',
        at: expect.any(Number),
      },
    ]);
  });
});

test('it hands the sending session one unanswered notice when the recipient of a queued message is removed', async () => {
  const ctx = setupTest();

  const daemon = await startTestDaemon({
    options: () => ({
      adapter: buildStubHarnessAdapter({ takesMessages: true }),
      targets: ctx.buildTargets(),
    }),
  });

  const send = (method: string, params?: Readonly<Record<string, unknown>>) =>
    daemon.client.sendRequest(method, params);

  const sender = await spawnNamedSession(send, 'sender', daemon.directory);
  const recipient = await spawnNamedSession(send, 'recipient', daemon.directory);
  const inside = await daemon.openClient({ session: sender });
  const tapClient = await daemon.openClient();
  const tap = await startStubTap(tapClient, sender, { notices: true });

  const sent = await inside.sendRequest('session.message', {
    session: recipient,
    text: 'archive the old logs',
  });

  // The first kill leaves an exited entry, whose next process could still take the message; the
  // second removes it.
  await daemon.client.sendRequest('session.kill', { session: recipient });
  await daemon.client.sendRequest('session.kill', { session: recipient });

  await waitFor(() => {
    expect<unknown[]>(tap.notices).toStrictEqual([
      {
        ev: 'InboxNotice',
        sessionID: sender,
        message: getString(sent, 'message'),
        from: recipient,
        status: 'unanswered',
        reason: 'session_ended',
        at: expect.any(Number),
      },
    ]);
  });

  const replayClient = await daemon.openClient();
  const replay = await startStubTap(replayClient, sender, { notices: true });

  expect(replay.notices).toStrictEqual([]);
  expect(tap.notices).toHaveLength(1);
});

test('it marks a message delivered before a restart unanswered for its sender and never hands it to the revived recipient', async () => {
  const ctx = setupTest();

  const daemon = await startTestDaemon({
    options: () => ({
      adapter: buildStubHarnessAdapter({ takesMessages: true }),
      targets: ctx.buildTargets(),
      restoreFleetOnRestart: true,

      // The stand-in never reports its boot, so a short cap keeps the restore from holding each
      // session up.
      restoreBootTimeoutMs: 10,
    }),
  });

  const spawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    name: 'sender',
    resume: 'agent-sender',
    cols: 80,
    rows: 24,
  });

  const spawnedRecipient = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    name: 'recipient',
    resume: 'agent-recipient',
    cols: 80,
    rows: 24,
  });

  const sender = String(getRecord(spawned, 'session')['id']);
  const recipient = String(getRecord(spawnedRecipient, 'session')['id']);

  const inside = await daemon.openClient({ session: sender });

  const sent = await inside.sendRequest('session.message', {
    session: recipient,
    text: 'rotate the staging keys',
  });

  const beforeClient = await daemon.openClient();
  const before = await startStubTap(beforeClient, recipient);

  await waitFor(async () => {
    const read = await daemon.client.sendRequest('message.get', { message: sent['message'] });

    expect(read['status']).toBe('delivered');
  });

  await daemon.restart();

  await waitFor(async () => {
    const listed = await daemon.client.sendRequest('session.list');

    expect(listed['sessions']).toPartiallyContain({ id: recipient, alive: true });
    expect(listed['sessions']).toPartiallyContain({ id: sender, alive: true });
  });

  const afterClient = await daemon.openClient();
  const after = await startStubTap(afterClient, recipient);

  const later = await daemon.client.sendRequest('session.message', {
    session: recipient,
    text: 'archive the build logs',
  });

  await waitFor(() => {
    expect<unknown[]>(after.messages).toStrictEqual([
      {
        ev: 'InboxMessage',
        sessionID: recipient,
        message: getString(later, 'message'),
        from: 'owner',
        sender: { kind: 'owner', name: 'owner' },
        text: 'archive the build logs',
        sentAt: expect.any(Number),
      },
    ]);
  });

  const read = await daemon.client.sendRequest('message.get', { message: sent['message'] });
  const tapClient = await daemon.openClient();
  const tap = await startStubTap(tapClient, sender, { notices: true });

  await waitFor(() => {
    expect<unknown[]>(tap.notices).toStrictEqual([
      {
        ev: 'InboxNotice',
        sessionID: sender,
        message: getString(sent, 'message'),
        from: recipient,
        status: 'unanswered',
        reason: 'session_ended',
        at: expect.any(Number),
      },
    ]);
  });

  expect(read).toMatchObject({ status: 'unanswered', unansweredReason: 'session_ended' });
  expect(before.messages).toHaveLength(1);
});

test('it hands one answer notice after a restart when the daemon stopped right after the answer settled the message', async () => {
  const ctx = setupTest();

  const notice = await ctx.startNoticeDaemon();

  const sent = await notice.inside.sendRequest('session.message', {
    session: notice.recipient,
    text: 'tag the release',
  });

  await notice.daemon.sendHookLines(
    { atcId: notice.sender, event: 'SessionStart', payload: { session_id: 'agent-sender' } },
    { atcId: notice.recipient, event: 'SessionStart', payload: { session_id: 'agent-recipient' } },
  );

  await waitFor(async () => {
    const listed = await notice.daemon.client.sendRequest('session.list');

    expect(listed['sessions']).toIncludeAllPartialMembers([
      { id: notice.sender, agentSessionID: 'agent-sender' },
      { id: notice.recipient, agentSessionID: 'agent-recipient' },
    ]);
  });

  await notice.daemon.stop();

  const store = await createStateStore(notice.daemon.dbPath);

  registerTestCleanup(() => store.stop());

  await store.updateMessagesAnswered(
    [toMessageID(String(sent['message']))],
    { atcID: toSessionID(notice.recipient) },
    { answer: 'the release is tagged', at: Date.now() },
  );

  await notice.daemon.restart();
  await notice.daemon.client.sendRequest('fleet.restore', { cols: 80, rows: 24 });

  await waitFor(async () => {
    const listed = await notice.daemon.client.sendRequest('session.list');

    expect(listed['sessions']).toPartiallyContain({ id: notice.sender, alive: true });
  });

  const tapClient = await notice.daemon.openClient();
  const tap = await startStubTap(tapClient, notice.sender, { notices: true });

  await waitFor(() => {
    expect<unknown[]>(tap.notices).toStrictEqual([
      {
        ev: 'InboxNotice',
        sessionID: notice.sender,
        message: getString(sent, 'message'),
        from: notice.recipient,
        status: 'answered',
        answer: 'the release is tagged',
        at: expect.any(Number),
      },
    ]);
  });
});

test('it hands no second answer notice when the answer is reported again after a restart', async () => {
  const ctx = setupTest();

  const notice = await ctx.startNoticeDaemon();

  const sent = await notice.inside.sendRequest('session.message', {
    session: notice.recipient,
    text: 'bump the version',
  });

  await notice.daemon.sendHookLines(
    { atcId: notice.sender, event: 'SessionStart', payload: { session_id: 'agent-sender' } },
    { atcId: notice.recipient, event: 'SessionStart', payload: { session_id: 'agent-recipient' } },
  );

  await waitFor(async () => {
    const listed = await notice.daemon.client.sendRequest('session.list');

    expect(listed['sessions']).toIncludeAllPartialMembers([
      { id: notice.sender, agentSessionID: 'agent-sender' },
      { id: notice.recipient, agentSessionID: 'agent-recipient' },
    ]);
  });

  await notice.daemon.stop();

  const store = await createStateStore(notice.daemon.dbPath);

  registerTestCleanup(() => store.stop());

  await store.updateMessagesAnswered(
    [toMessageID(String(sent['message']))],
    { atcID: toSessionID(notice.recipient) },
    { answer: 'the version is bumped', at: Date.now() },
  );

  await notice.daemon.restart();
  await notice.daemon.client.sendRequest('fleet.restore', { cols: 80, rows: 24 });

  await waitFor(async () => {
    const listed = await notice.daemon.client.sendRequest('session.list');

    expect(listed['sessions']).toPartiallyContain({ id: notice.recipient, alive: true });
    expect(listed['sessions']).toPartiallyContain({ id: notice.sender, alive: true });
  });

  const tapClient = await notice.daemon.openClient();
  const tap = await startStubTap(tapClient, notice.sender, { notices: true });

  await waitFor(() => {
    expect(tap.notices).toHaveLength(1);
  });

  await notice.daemon.sendHookLines({
    atcId: notice.recipient,
    event: 'Note',
    payload: { kind: 'answered', message: sent['message'], answer: 'the version is bumped' },
  });

  await waitFor(() => {
    expect(notice.noteIgnored).toHaveBeenCalledWith(notice.recipient, 'answered');
  });

  const replayClient = await notice.daemon.openClient();
  const replay = await startStubTap(replayClient, notice.sender, { notices: true });

  expect(replay.notices).toStrictEqual([]);
  expect(tap.notices).toHaveLength(1);
});

test('it keeps the answer notice of an exited sender queued and hands it over once the sender revives', async () => {
  const planSpawn = mock(() => ({ bin: 'sleep', args: ['30'] })).mockReturnValueOnce({
    bin: 'head',
    args: ['-n', '1'],
  });

  const ctx = setupTest();

  const notice = await ctx.startNoticeDaemon({ planSpawn });

  await notice.daemon.sendHookLines({
    atcId: notice.sender,
    event: 'SessionStart',
    payload: { session_id: 'agent-sender' },
  });

  await waitFor(async () => {
    const listed = await notice.daemon.client.sendRequest('session.list');

    expect(listed['sessions']).toPartiallyContain({
      id: notice.sender,
      agentSessionID: 'agent-sender',
    });
  });

  const sent = await notice.inside.sendRequest('session.message', {
    session: notice.recipient,
    text: 'review the diff',
  });

  await notice.daemon.client.sendRequest('session.input', {
    session: notice.sender,
    data: 'end\r',
  });

  await waitFor(async () => {
    const listed = await notice.daemon.client.sendRequest('session.list');

    expect(listed['sessions']).toPartiallyContain({ id: notice.sender, alive: false });
  });

  await notice.daemon.sendHookLines({
    atcId: notice.recipient,
    event: 'Note',
    payload: { kind: 'answered', message: sent['message'], answer: 'the diff looks fine' },
  });

  await waitFor(async () => {
    const read = await notice.daemon.client.sendRequest('events.read', { session: notice.sender });

    expect(read['events']).toPartiallyContain({ kind: 'notice-queued', message: sent['message'] });
  });

  await notice.daemon.client.sendRequest('fleet.restore', { cols: 80, rows: 24 });

  await waitFor(async () => {
    const listed = await notice.daemon.client.sendRequest('session.list');

    expect(listed['sessions']).toPartiallyContain({ id: notice.sender, alive: true });
  });

  const tapClient = await notice.daemon.openClient();
  const tap = await startStubTap(tapClient, notice.sender, { notices: true });

  await waitFor(() => {
    expect(tap.notices).toPartiallyContain({
      message: sent['message'],
      status: 'answered',
      answer: 'the diff looks fine',
    });
  });
});

test('it spawns a grok session when a grok adapter is registered', async () => {
  const ctx = setupTest();

  const stubbed = await ctx.startGrokStubDaemon();

  const ok = await stubbed.daemon.client.sendRequest('session.spawn', {
    cwd: stubbed.daemon.directory,
    agent: 'grok',
    cols: 80,
    rows: 24,
  });

  expect(ok['session']).toMatchObject({ agent: 'grok' });
});

test('it revives a grok session from a captured id when summary.json is missing', async () => {
  const ctx = setupTest();

  const stubbed = await ctx.startGrokStubDaemon();

  const spawned = await stubbed.daemon.client.sendRequest('session.spawn', {
    cwd: stubbed.daemon.directory,
    agent: 'grok',
    resume: 'g-revive',
    cols: 80,
    rows: 24,
  });

  const id = getRecord(spawned, 'session')['id'];

  await stubbed.daemon.client.sendRequest('session.kill', { session: id });

  const killed = await stubbed.daemon.client.sendRequest('session.list');

  const adopted = await stubbed.daemon.client.sendRequest('session.adopt', {
    session: id,
    cols: 80,
    rows: 24,
  });

  const listed = await stubbed.daemon.client.sendRequest('session.list');

  expect(killed).toStrictEqual({ sessions: [expect.objectContaining({ id, alive: false })] });
  expect(adopted).toStrictEqual({});
  expect(listed).toStrictEqual({ sessions: [expect.objectContaining({ id, alive: true })] });
});

test('it keeps last-used on a spawn that has not reported SessionStart', async () => {
  const ctx = setupTest();

  const stubbed = await ctx.startGrokStubDaemon();

  stubbed.agents.holdStart('grok');

  await stubbed.daemon.client.sendRequest('session.spawn', {
    cwd: stubbed.daemon.directory,
    agent: 'grok',
    cols: 80,
    rows: 24,
  });

  // The store runs one write at a time in order, and the spawn's last write
  // records its directory, so once that directory lists, every write the
  // spawn made has landed.
  await waitFor(async () => {
    const listed = await stubbed.daemon.client.sendRequest('dirs.list');

    expect(listed).toStrictEqual({ dirs: [stubbed.daemon.directory] });
  });

  const probe = await openDaemonClient(stubbed.daemon.socketPath);

  registerTestCleanup(() => {
    probe.stop();
  });

  const hello = await probe.sendHello(stubbed.daemon.build);

  expect(hello).toMatchObject({ lastUsedAgent: 'claude' });
});

test('it spawns claude when a spawn omits agent after another agent was last used', async () => {
  const ctx = setupTest();

  const stubbed = await ctx.startGrokStubDaemon();

  await stubbed.daemon.stop();

  const store = await createStateStore(stubbed.daemon.dbPath);

  registerTestCleanup(() => store.stop());

  await store.writeLastUsedAgent('grok');
  await store.stop();
  await stubbed.daemon.restart();

  const spawned = await stubbed.daemon.client.sendRequest('session.spawn', {
    cwd: stubbed.daemon.directory,
    cols: 80,
    rows: 24,
  });

  expect(spawned['session']).toMatchObject({ agent: 'claude' });
});

test('it starts the next stored session once the default boot cap passes', async () => {
  const clock = buildStubClock(0);
  const planSpawn = mock(() => ({ bin: 'sleep', args: ['30'] }));

  updateEnv('ATC_RESTORE_BOOT_TIMEOUT_MS', undefined);

  await startTestDaemon({
    options: async (paths) => {
      const seed = await createStateStore(paths.dbPath);

      registerTestCleanup(() => seed.stop());

      await seed.writeFleet([
        buildMockFleetEntry({ sessionID: toSessionID('s-a'), cwd: paths.directory }),
        buildMockFleetEntry({ sessionID: toSessionID('s-b'), cwd: paths.directory }),
      ]);

      await seed.stop();

      return {
        adapter: buildMockAgentAdapter({ planSpawn }),
        restoreFleetOnRestart: true,
        clock,
      };
    },
  });

  await waitFor(() => {
    expect(clock.collectPending()).toStrictEqual([15_000]);
  });

  clock.advance(14_999);

  const spawnsBeforeCap = planSpawn.mock.calls.length;

  clock.advance(1);

  await waitFor(() => {
    expect(planSpawn).toHaveBeenCalledTimes(2);
  });

  expect(spawnsBeforeCap).toBe(1);
});

test('it caps the boot wait at the restore boot timeout setting', async () => {
  const clock = buildStubClock(0);

  updateEnv('ATC_RESTORE_BOOT_TIMEOUT_MS', '250');

  await startTestDaemon({
    options: async (paths) => {
      const seed = await createStateStore(paths.dbPath);

      registerTestCleanup(() => seed.stop());

      await seed.writeFleet([
        buildMockFleetEntry({ sessionID: toSessionID('s-a'), cwd: paths.directory }),
        buildMockFleetEntry({ sessionID: toSessionID('s-b'), cwd: paths.directory }),
      ]);

      await seed.stop();

      return {
        adapter: buildMockAgentAdapter({ planSpawn: () => ({ bin: 'sleep', args: ['30'] }) }),
        restoreFleetOnRestart: true,
        clock,
      };
    },
  });

  await waitFor(() => {
    expect(clock.collectPending()).toStrictEqual([250]);
  });
});

test('it sends no message to the sessions it restores after a restart', async () => {
  const clock = buildStubClock(0);
  const settles: RestoreSettled[] = [];

  const daemon = await startTestDaemon({
    options: async (paths) => {
      const seed = await createStateStore(paths.dbPath);

      registerTestCleanup(() => seed.stop());

      await seed.writeFleet([
        buildMockFleetEntry({
          sessionID: toSessionID('s-a'),
          agentSessionID: toAgentSessionID('a-a'),
          cwd: paths.directory,
        }),
        buildMockFleetEntry({ sessionID: toSessionID('s-b'), cwd: paths.directory }),
      ]);

      await seed.recordEvent(
        { atcId: toSessionID('s-a'), event: 'UserPromptSubmit', payload: { session_id: 'a-a' } },
        { kind: 'working' },
      );

      await seed.stop();

      return {
        adapter: buildMockAgentAdapter({ takesMessages: true }),
        restoreFleetOnRestart: true,
        restoreBootTimeoutMs: 10,
        clock,
        onRestoreSettled: (settled) => {
          settles.push(settled);
        },
      };
    },
  });

  await waitFor(() => {
    expect(clock.collectPending()).toStrictEqual([10]);
  });

  clock.advance(10);

  await waitFor(() => {
    expect(settles).toStrictEqual([{ restored: 2, outcome: 'finished' }]);
  });

  const store = await createStateStore(daemon.dbPath);

  registerTestCleanup(() => store.stop());

  const pendingA = await store.readPendingMessages({ atcID: toSessionID('s-a') });
  const pendingB = await store.readPendingMessages({ atcID: toSessionID('s-b') });

  expect(pendingA).toStrictEqual([]);
  expect(pendingB).toStrictEqual([]);
});

test('it starts none of the stored sessions when the option is unset', async () => {
  const planSpawn = mock(() => ({ bin: 'sleep', args: ['30'] }));
  const skips: string[] = [];

  const daemon = await startTestDaemon({
    options: async (paths) => {
      const seed = await createStateStore(paths.dbPath);

      registerTestCleanup(() => seed.stop());

      await seed.writeFleet([
        buildMockFleetEntry({ sessionID: toSessionID('s-a'), cwd: paths.directory }),
      ]);

      await seed.stop();

      return {
        adapter: buildMockAgentAdapter({ planSpawn }),
        onRestoreSkipped: (reason) => {
          skips.push(reason);
        },
      };
    },
  });

  const listed = await daemon.client.sendRequest('session.list');

  expect(skips).toStrictEqual(['disabled']);
  expect(listed['sessions']).toStrictEqual([]);
  expect(planSpawn.mock.calls).toStrictEqual([]);
});

test('it restores the stored sessions on fleet.restore when the option is unset', async () => {
  const daemon = await startTestDaemon({
    options: async (paths) => {
      const seed = await createStateStore(paths.dbPath);

      registerTestCleanup(() => seed.stop());

      await seed.writeFleet([
        buildMockFleetEntry({ sessionID: toSessionID('s-a'), cwd: paths.directory }),
      ]);

      await seed.stop();

      return { adapter: buildMockAgentAdapter() };
    },
  });

  await daemon.client.sendRequest('fleet.restore', { cols: 80, rows: 24 });

  const listed = await daemon.client.sendRequest('session.list');

  expect(listed['sessions']).toMatchObject([{ id: 's-a', alive: true }]);
});

test('it restores one local session after a local spawn resumes the agent session of a stored row without a target identity', async () => {
  const daemon = await startTestDaemon({
    options: async (paths) => {
      const seed = await createStateStore(paths.dbPath);

      registerTestCleanup(() => seed.stop());

      await seed.writeFleet([
        buildMockFleetEntry({
          sessionID: toSessionID('s-legacy'),
          agentSessionID: toAgentSessionID('a-shared'),
          cwd: paths.directory,
        }),
      ]);

      await seed.stop();

      return { adapter: buildMockAgentAdapter() };
    },
  });

  await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    cols: 80,
    rows: 24,
    resume: 'a-shared',
    target: 'local',
  });

  await daemon.restart();
  await daemon.client.sendRequest('fleet.restore', { cols: 80, rows: 24 });

  const listed = await daemon.client.sendRequest('session.list');

  expect(listed['sessions']).toMatchObject([{ alive: true }]);
});

test('it restores the rest of the fleet past rows whose repository cannot be resolved', async () => {
  const locked = createTempDir('atc-daemon-fleet-locked-').path;
  const clock = buildStubClock(0);
  const settles: RestoreSettled[] = [];

  await mkdir(join(locked, 'work'));
  await chmod(locked, 0o000);

  registerTestCleanup(() => chmod(locked, 0o700));

  const daemon = await startTestDaemon({
    options: async (paths) => {
      const seed = await createStateStore(paths.dbPath);

      registerTestCleanup(() => seed.stop());

      await seed.writeFleet([
        buildMockFleetEntry({ sessionID: toSessionID('s-local'), cwd: paths.directory }),
        buildMockFleetEntry({
          sessionID: toSessionID('s-cloud'),
          cwd: join(paths.directory, 'cloud-main'),
          target: 'cloud',
          exited: true,
        }),
        buildMockFleetEntry({ sessionID: toSessionID('s-locked'), cwd: join(locked, 'work') }),
        buildMockFleetEntry({
          sessionID: toSessionID('s-killed'),
          cwd: paths.directory,
          exited: true,
        }),
        buildMockFleetEntry({ sessionID: toSessionID('s-after'), cwd: paths.directory }),
      ]);

      await seed.stop();

      return {
        adapter: buildMockAgentAdapter(),
        restoreFleetOnRestart: true,
        restoreBootTimeoutMs: 10,
        clock,
        onRestoreSettled: (settled) => {
          settles.push(settled);
        },
      };
    },
  });

  await waitFor(() => {
    expect(clock.collectPending()).toStrictEqual([10]);
  });

  clock.advance(10);

  await waitFor(() => {
    expect(clock.collectPending()).toStrictEqual([10]);
  });

  clock.advance(10);

  await waitFor(() => {
    expect(settles).toHaveLength(1);
  });

  const listed = await daemon.client.sendRequest('session.list');

  expect(listed['sessions']).toIncludeSameMembers([
    expect.objectContaining({ id: 's-local', mode: 'pty', alive: true }),
    expect.objectContaining({ id: 's-cloud', alive: false }),
    expect.objectContaining({ id: 's-locked' }),
    expect.objectContaining({ id: 's-killed', alive: false }),
    expect.objectContaining({ id: 's-after', mode: 'pty', alive: true }),
  ]);
});

test('it forgets an exited session on a target the daemon cannot use', async () => {
  const settles: RestoreSettled[] = [];

  const daemon = await startTestDaemon({
    options: async (paths) => {
      const seed = await createStateStore(paths.dbPath);

      registerTestCleanup(() => seed.stop());

      await seed.writeFleet([
        buildMockFleetEntry({
          sessionID: toSessionID('s-cloud'),
          cwd: join(paths.directory, 'cloud-main'),
          target: 'cloud',
          exited: true,
        }),
      ]);

      await seed.stop();

      return {
        adapter: buildMockAgentAdapter(),
        restoreFleetOnRestart: true,
        onRestoreSettled: (settled) => {
          settles.push(settled);
        },
      };
    },
  });

  await waitFor(() => {
    expect(settles).toStrictEqual([{ restored: 1, outcome: 'finished' }]);
  });

  await daemon.client.sendRequest('session.forget', { session: 's-cloud' });

  const after = await daemon.client.sendRequest('session.list');

  expect(after['sessions']).toStrictEqual([]);
});

test('it lists a restored exited worktree session under the worktree itself', async () => {
  const settles: RestoreSettled[] = [];

  const daemon = await startTestDaemon({
    options: async (paths) => {
      const worktree = join(paths.directory, 'wt');

      await mkdir(worktree);

      await Bun.write(
        join(worktree, '.git'),
        `gitdir: ${paths.directory}/main/.git/worktrees/wt\n`,
      );

      const seed = await createStateStore(paths.dbPath);

      registerTestCleanup(() => seed.stop());

      await seed.writeFleet([
        buildMockFleetEntry({ sessionID: toSessionID('s-wt'), cwd: worktree, exited: true }),
      ]);

      await seed.stop();

      return {
        adapter: buildMockAgentAdapter(),
        restoreFleetOnRestart: true,
        onRestoreSettled: (settled) => {
          settles.push(settled);
        },
      };
    },
  });

  await waitFor(() => {
    expect(settles).toStrictEqual([{ restored: 1, outcome: 'finished' }]);
  });

  const listed = await daemon.client.sendRequest('session.list');

  expect(listed['sessions']).toMatchObject([
    { id: 's-wt', repoRoot: join(daemon.directory, 'wt') },
  ]);
});

test('it regroups a revived exited worktree session under its repository', async () => {
  const settles: RestoreSettled[] = [];

  const daemon = await startTestDaemon({
    options: async (paths) => {
      const worktree = join(paths.directory, 'wt');

      await mkdir(worktree);

      await Bun.write(
        join(worktree, '.git'),
        `gitdir: ${paths.directory}/main/.git/worktrees/wt\n`,
      );

      const seed = await createStateStore(paths.dbPath);

      registerTestCleanup(() => seed.stop());

      await seed.writeFleet([
        buildMockFleetEntry({ sessionID: toSessionID('s-wt'), cwd: worktree, exited: true }),
      ]);

      await seed.stop();

      return {
        adapter: buildMockAgentAdapter(),
        restoreFleetOnRestart: true,
        onRestoreSettled: (settled) => {
          settles.push(settled);
        },
      };
    },
  });

  await waitFor(() => {
    expect(settles).toStrictEqual([{ restored: 1, outcome: 'finished' }]);
  });

  await daemon.client.sendRequest('session.adopt', { session: 's-wt', cols: 80, rows: 24 });

  const after = await daemon.client.sendRequest('session.list');

  expect(after['sessions']).toMatchObject([
    { id: 's-wt', alive: true, repoRoot: join(daemon.directory, 'main') },
  ]);
});

test('it keeps every stored fleet row restorable when a spawn writes the fleet before the restore', async () => {
  const daemon = await startTestDaemon({
    prefix: 'atc-daemon-fleet-',
    options: async (paths) => {
      const store = await createStateStore(paths.dbPath);

      registerTestCleanup(() => store.stop());

      await store.writeFleet([
        buildMockFleetEntry({
          sessionID: toSessionID('s-live-a'),
          name: 'live-a',
          cwd: paths.directory,
        }),
        buildMockFleetEntry({
          sessionID: toSessionID('s-live-b'),
          name: 'live-b',
          cwd: paths.directory,
        }),
        buildMockFleetEntry({
          sessionID: toSessionID('s-exited-a'),
          name: 'exited-a',
          cwd: paths.directory,
          exited: true,
        }),
        buildMockFleetEntry({
          sessionID: toSessionID('s-exited-b'),
          name: 'exited-b',
          cwd: paths.directory,
          exited: true,
        }),
      ]);

      await store.stop();

      return { adapter: buildMockAgentAdapter() };
    },
  });

  await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    agent: 'claude',
    name: 'fresh',
    cols: 80,
    rows: 24,
  });

  const restored = await daemon.client.sendRequest('fleet.restore', { cols: 80, rows: 24 });
  const listed = await daemon.client.sendRequest('session.list');

  expect(restored).toStrictEqual({ restored: 4 });

  expect(listed['sessions']).toIncludeSameMembers([
    expect.objectContaining({ id: 's-live-a', name: 'live-a', alive: true }),
    expect.objectContaining({ id: 's-live-b', name: 'live-b', alive: true }),
    expect.objectContaining({ id: 's-exited-a', name: 'exited-a', alive: false }),
    expect.objectContaining({ id: 's-exited-b', name: 'exited-b', alive: false }),
    expect.objectContaining({ name: 'fresh', alive: true }),
  ]);
});

test('it keeps every stored fleet row when a rename and a deliberate kill write the fleet before the restore', async () => {
  const daemon = await startTestDaemon({
    prefix: 'atc-daemon-fleet-',
    options: async (paths) => {
      const store = await createStateStore(paths.dbPath);

      registerTestCleanup(() => store.stop());

      await store.writeFleet([
        buildMockFleetEntry({
          sessionID: toSessionID('s-live-a'),
          name: 'live-a',
          cwd: paths.directory,
        }),
        buildMockFleetEntry({
          sessionID: toSessionID('s-exited-a'),
          name: 'exited-a',
          cwd: paths.directory,
          exited: true,
        }),
      ]);

      await store.stop();

      return { adapter: buildMockAgentAdapter() };
    },
  });

  const spawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    agent: 'claude',
    name: 'fresh',
    cols: 80,
    rows: 24,
  });

  const sessionID = getRecord(spawned, 'session')['id'];

  await daemon.client.sendRequest('session.update', { session: sessionID, name: 'renamed' });
  await daemon.client.sendRequest('session.kill', { session: sessionID });
  await daemon.client.sendRequest('session.kill', { session: sessionID });

  const restored = await daemon.client.sendRequest('fleet.restore', { cols: 80, rows: 24 });
  const listed = await daemon.client.sendRequest('session.list');

  expect(restored).toStrictEqual({ restored: 2 });

  expect(listed['sessions']).toIncludeSameMembers([
    expect.objectContaining({ id: 's-live-a', name: 'live-a', alive: true }),
    expect.objectContaining({ id: 's-exited-a', name: 'exited-a', alive: false }),
  ]);
});

test('it answers the eject of a terminal session with an empty reply', async () => {
  const ctx = await setupTest().startHeadlessDaemon();
  const sessionID = await ctx.spawnTerminal();

  const ejected = await ctx.daemon.client.sendRequest('session.eject', {
    session: sessionID,
    prompt: 'keep going',
  });

  expect(ejected).toStrictEqual({});
});

test('it ejects a terminal session into a headless run with its agent id', async () => {
  const ctx = await setupTest().startHeadlessDaemon();
  const sessionID = await ctx.spawnTerminal();

  await ctx.daemon.client.sendRequest('session.eject', {
    session: sessionID,
    prompt: 'keep going',
  });

  ctx.scheduler.runTimer(4000);

  await waitFor(() => {
    expect(ctx.runs.map((run) => run.request)).toStrictEqual([
      {
        cwd: ctx.daemon.directory,
        prompt: 'keep going',
        resume: toAgentSessionID('sess-123'),
        sessionID,
        recordPath: join(ctx.daemon.directory, 'records', `${sessionID}.json`),
        reporterSocket: join(ctx.daemon.directory, 'reporter.sock'),
      },
    ]);
  });
});

test("it ejects a session into a headless run with the spawn's plugin folders, ~ expanded", async () => {
  const ctx = await setupTest().startPluginDirsDaemon();

  const spawned = await ctx.daemon.client.sendRequest('session.spawn', {
    cwd: ctx.daemon.directory,
    resume: 'sess-123',
    pluginDirs: ['~/plugins/band'],
    cols: 80,
    rows: 24,
  });

  await ctx.daemon.client.sendRequest('session.eject', {
    session: getRecord(spawned, 'session')['id'],
    prompt: 'keep going',
  });

  ctx.scheduler.runTimer(4000);

  const run = await ctx.headless.waitForRun(0);

  expect(run.request.pluginDirs).toStrictEqual([ctx.folder]);
});

test('it lists an ejected session as a running headless session', async () => {
  const ctx = await setupTest().startHeadlessDaemon();
  const sessionID = await ctx.spawnTerminal();

  await ctx.daemon.client.sendRequest('session.eject', {
    session: sessionID,
    prompt: 'keep going',
  });

  ctx.scheduler.runTimer(4000);

  await waitFor(() => {
    expect(ctx.runs).toHaveLength(1);
  });

  const listed = await ctx.daemon.client.sendRequest('session.list');

  expect(listed['sessions']).toMatchObject([{ mode: 'headless', alive: true, state: 'working' }]);
});

test('it starts the headless run of an ejected workspace session without its workspace credential', async () => {
  const ctx = await setupTest().startHeadlessDaemon();

  updateEnv('ATC_TEST_WORKSPACE_CRED', 'fixture-not-a-secret');

  const spawned = await ctx.daemon.client.sendRequest('session.spawn', {
    cwd: join(ctx.daemon.directory, 'ws'),
    resume: 'sess-ws',
    workspace: {
      kind: 'git',
      url: ctx.upstreamURL,
      ref: 'main',
      credentialRef: { kind: 'env', name: 'ATC_TEST_WORKSPACE_CRED' },
    },
  });

  const sessionID = toSessionID(String(getRecord(spawned, 'session')['id']));

  await ctx.daemon.client.sendRequest('session.eject', {
    session: sessionID,
    prompt: 'keep going',
  });

  ctx.scheduler.runTimer(4000);

  await waitFor(() => {
    expect(ctx.runs.map((run) => run.request)).toStrictEqual([
      {
        cwd: join(ctx.daemon.directory, 'ws'),
        prompt: 'keep going',
        resume: toAgentSessionID('sess-ws'),
        sessionID,
        withheldEnv: ['ATC_TEST_WORKSPACE_CRED', 'GIT_ASKPASS', 'ATC_GIT_ASKPASS_SECRET'],
        recordPath: join(ctx.daemon.directory, 'records', `${sessionID}.json`),
        reporterSocket: join(ctx.daemon.directory, 'reporter.sock'),
      },
    ]);
  });
});

test('it reports a finished headless turn as done', async () => {
  const ctx = await setupTest().startHeadlessDaemon();
  const sessionID = await ctx.spawnTerminal();

  await ctx.daemon.client.sendRequest('session.eject', { session: sessionID });

  ctx.scheduler.runTimer(4000);

  const run = await ctx.waitForRun(0);

  run.events.onDone('wrapped up cleanly');

  await waitFor(() => {
    expect(
      ctx.daemon.events
        .filter((event) => event.ev === 'SessionState')
        .map((event) => event.session),
    ).toPartiallyContain({
      id: sessionID,
      state: 'done',
      lastMsg: 'wrapped up cleanly',
    });
  });
});

test('it reports a failed headless turn as an error', async () => {
  const ctx = await setupTest().startHeadlessDaemon();
  const sessionID = await ctx.spawnTerminal();

  await ctx.daemon.client.sendRequest('session.eject', { session: sessionID });

  ctx.scheduler.runTimer(4000);

  const run = await ctx.waitForRun(0);

  run.events.onFailed('stuck on a decision');

  await waitFor(() => {
    expect(
      ctx.daemon.events
        .filter((event) => event.ev === 'SessionState')
        .map((event) => event.session),
    ).toPartiallyContain({
      id: sessionID,
      state: 'error',
      lastMsg: 'stuck on a decision',
    });
  });
});

test("it keeps a finished headless turn's whole final message as the latest result", async () => {
  const ctx = await setupTest().startHeadlessDaemon();

  const result = `Fixed the auth bug.\n\n${'The token refresh now retries once. '.repeat(10)}`;

  const sessionID = await ctx.spawnTerminal();

  await ctx.daemon.client.sendRequest('session.eject', { session: sessionID });

  ctx.scheduler.runTimer(4000);

  const run = await ctx.waitForRun(0);

  run.events.onDone(result);

  await waitFor(() => {
    expect(
      ctx.daemon.events
        .filter((event) => event.ev === 'SessionState')
        .map((event) => event.session),
    ).toPartiallyContain({ id: sessionID, state: 'done' });
  });

  const record = await ctx.daemon.client.sendRequest('session.get', { session: sessionID });

  expect(record['result']).toBe(result);
});

test("it shows a finished headless turn's result as the session's latest detail", async () => {
  const ctx = await setupTest().startHeadlessDaemon();
  const sessionID = await ctx.spawnTerminal();

  await ctx.daemon.client.sendRequest('session.eject', { session: sessionID });

  ctx.scheduler.runTimer(4000);

  const run = await ctx.waitForRun(0);

  run.events.onDone('all green after the retry fix');

  await waitFor(() => {
    expect(
      ctx.daemon.events
        .filter((event) => event.ev === 'SessionState')
        .map((event) => event.session),
    ).toPartiallyContain({
      id: sessionID,
      state: 'done',
      lastDetail: 'all green after the retry fix',
    });
  });
});

test("it records a headless turn's prompt in the event trail", async () => {
  const ctx = await setupTest().startHeadlessDaemon();
  const sessionID = await ctx.spawnTerminal();
  const empty = await ctx.daemon.client.sendRequest('events.read', {});

  await ctx.daemon.client.sendRequest('session.eject', {
    session: sessionID,
    prompt: 'keep going',
  });

  ctx.scheduler.runTimer(4000);

  const started = await ctx.daemon.client.sendRequest('events.read', {
    cursor: empty['cursor'],
    waitMs: 5000,
  });

  expect(started['events']).toStrictEqual([
    expect.objectContaining({ session: sessionID, kind: 'working', detail: 'keep going' }),
  ]);
});

test("it records a headless turn's finish in the event trail", async () => {
  const ctx = await setupTest().startHeadlessDaemon();
  const sessionID = await ctx.spawnTerminal();
  const empty = await ctx.daemon.client.sendRequest('events.read', {});

  await ctx.daemon.client.sendRequest('session.eject', {
    session: sessionID,
    prompt: 'keep going',
  });

  ctx.scheduler.runTimer(4000);

  const started = await ctx.daemon.client.sendRequest('events.read', {
    cursor: empty['cursor'],
    waitMs: 5000,
  });

  const run = await ctx.waitForRun(0);

  run.events.onDone('all green');

  const finished = await ctx.daemon.client.sendRequest('events.read', {
    cursor: started['cursor'],
    waitMs: 5000,
  });

  expect(finished['events']).toStrictEqual([
    expect.objectContaining({ session: sessionID, kind: 'done', detail: 'all green' }),
  ]);
});

test('it records a stuck headless turn as needs-input in the event trail', async () => {
  const ctx = await setupTest().startHeadlessDaemon();
  const sessionID = await ctx.spawnTerminal();
  const empty = await ctx.daemon.client.sendRequest('events.read', {});

  await ctx.daemon.client.sendRequest('session.eject', {
    session: sessionID,
    prompt: 'keep going',
  });

  ctx.scheduler.runTimer(4000);

  const started = await ctx.daemon.client.sendRequest('events.read', {
    cursor: empty['cursor'],
    waitMs: 5000,
  });

  const run = await ctx.waitForRun(0);

  run.events.onFailed('stuck on a decision');

  const stuck = await ctx.daemon.client.sendRequest('events.read', {
    cursor: started['cursor'],
    waitMs: 5000,
  });

  expect(stuck['events']).toStrictEqual([
    expect.objectContaining({
      session: sessionID,
      kind: 'error',
      detail: 'stuck on a decision',
    }),
  ]);
});

test('it starts the next headless turn from session input once idle', async () => {
  const ctx = await setupTest().startHeadlessDaemon();
  const sessionID = await ctx.spawnTerminal();

  await ctx.daemon.client.sendRequest('session.eject', { session: sessionID });

  ctx.scheduler.runTimer(4000);

  const run = await ctx.waitForRun(0);

  run.events.onDone('wrapped up cleanly');

  await waitFor(() => {
    expect(
      ctx.daemon.events
        .filter((event) => event.ev === 'SessionState')
        .map((event) => event.session),
    ).toPartiallyContain({ id: sessionID, state: 'done' });
  });

  const answered = await ctx.daemon.client.sendRequest('session.input', {
    session: sessionID,
    data: 'next task\n',
  });

  expect(answered).toStrictEqual({});

  expect(ctx.runs.map((started) => started.request)).toStrictEqual([
    {
      cwd: ctx.daemon.directory,
      prompt:
        'Continue the task autonomously. Verify your work as you go and stop when it is complete.',
      resume: toAgentSessionID('sess-123'),
      sessionID,
      recordPath: join(ctx.daemon.directory, 'records', `${sessionID}.json`),
      reporterSocket: join(ctx.daemon.directory, 'reporter.sock'),
    },
    {
      cwd: ctx.daemon.directory,
      prompt: 'next task',
      resume: toAgentSessionID('sess-123'),
      sessionID,
      recordPath: join(ctx.daemon.directory, 'records', `${sessionID}.json`),
      reporterSocket: join(ctx.daemon.directory, 'reporter.sock'),
    },
  ]);
});

test('it refuses input to a headless session mid-run', async () => {
  const ctx = await setupTest().startHeadlessDaemon();
  const sessionID = await ctx.spawnTerminal();

  await ctx.daemon.client.sendRequest('session.eject', { session: sessionID });

  ctx.scheduler.runTimer(4000);

  await waitFor(() => {
    expect(ctx.runs).toHaveLength(1);
  });

  expect(
    ctx.daemon.client.sendRequest('session.input', { session: sessionID, data: 'hasty\n' }),
  ).rejects.toMatchObject({ code: 'too_slow' });
});

test('it adopts a headless session back into a terminal', async () => {
  const ctx = await setupTest().startHeadlessDaemon();
  const sessionID = await ctx.spawnTerminal();

  await ctx.daemon.client.sendRequest('session.eject', { session: sessionID });

  ctx.scheduler.runTimer(4000);

  const run = await ctx.waitForRun(0);

  run.events.onDone('wrapped up cleanly');

  await waitFor(() => {
    expect(
      ctx.daemon.events
        .filter((event) => event.ev === 'SessionState')
        .map((event) => event.session),
    ).toPartiallyContain({ id: sessionID, state: 'done' });
  });

  const adopted = await ctx.daemon.client.sendRequest('session.adopt', {
    session: sessionID,
    cols: 90,
    rows: 28,
  });

  const listed = await ctx.daemon.client.sendRequest('session.list');

  expect(adopted).toStrictEqual({});

  expect(listed).toMatchObject({
    sessions: [{ id: sessionID, mode: 'pty', alive: true, state: 'working' }],
  });
});

test('it stops the headless run of a session whose adopt is refused while its terminal is set up', async () => {
  const headless = buildStubHeadlessRunner();
  const scheduler = buildStubTimeoutScheduler();
  let refuseSpawn = false;

  const daemon = await startTestDaemon({
    prefix: 'atc-headless-',
    options: () => ({
      adapter: buildMockAgentAdapter({
        headlessRunner: headless.runner,
        planSpawn: () => {
          if (refuseSpawn) {
            throw new AtcError('unsupported_operation', 'the agent refuses this start');
          }

          return { bin: 'sleep', args: ['30'] };
        },
      }),
      scheduleEjectSettle: scheduler.schedule,
    }),
  });

  const spawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    name: 'handoff',
    resume: 'sess-123',
    cols: 80,
    rows: 24,
  });

  const sessionID = toSessionID(String(getRecord(spawned, 'session')['id']));

  await daemon.client.sendRequest('session.eject', { session: sessionID, prompt: 'keep going' });

  scheduler.runTimer(4000);

  await headless.waitForRun(0);

  refuseSpawn = true;

  const adopted = daemon.client.sendRequest('session.adopt', {
    session: sessionID,
    cols: 80,
    rows: 24,
  });

  await adopted.catch(() => null);

  const listed = await daemon.client.sendRequest('session.list');

  expect(adopted).rejects.toMatchObject({ code: 'unsupported_operation' });
  expect(headless.runs.map((run) => run.stopped)).toStrictEqual([true]);
  expect(listed['sessions']).toMatchObject([{ id: sessionID, mode: 'headless' }]);
});

test('it keeps the headless run of a session whose adopt is refused for a plugin folder that is gone', async () => {
  const ctx = await setupTest().startPluginDirsDaemon();

  const spawned = await ctx.daemon.client.sendRequest('session.spawn', {
    cwd: ctx.daemon.directory,
    resume: 'sess-123',
    pluginDirs: ['~/plugins/band'],
    cols: 80,
    rows: 24,
  });

  const sessionID = toSessionID(String(getRecord(spawned, 'session')['id']));

  await ctx.daemon.client.sendRequest('session.eject', {
    session: sessionID,
    prompt: 'keep going',
  });

  ctx.scheduler.runTimer(4000);

  await ctx.headless.waitForRun(0);

  rmSync(ctx.folder, { recursive: true });

  const adopted = ctx.daemon.client.sendRequest('session.adopt', {
    session: sessionID,
    cols: 80,
    rows: 24,
  });

  await adopted.catch(() => null);

  const listed = await ctx.daemon.client.sendRequest('session.list');

  expect(adopted).rejects.toMatchObject({
    code: 'bad_args',
    message: `plugin folder '${ctx.folder}' does not exist`,
  });

  expect(ctx.headless.runs.map((run) => run.stopped)).toStrictEqual([false]);

  expect(listed['sessions']).toMatchObject([
    { id: sessionID, mode: 'headless', alive: true, state: 'working' },
  ]);
});

test("it keeps the headless run of a session whose adopt is refused for a plugin folder the agent's config sets that is gone", async () => {
  const ctx = await setupTest().startPluginDirsDaemon({ isConfigured: true });

  const spawned = await ctx.daemon.client.sendRequest('session.spawn', {
    cwd: ctx.daemon.directory,
    resume: 'sess-123',
    cols: 80,
    rows: 24,
  });

  const sessionID = toSessionID(String(getRecord(spawned, 'session')['id']));

  await ctx.daemon.client.sendRequest('session.eject', {
    session: sessionID,
    prompt: 'keep going',
  });

  ctx.scheduler.runTimer(4000);

  await ctx.headless.waitForRun(0);

  rmSync(ctx.folder, { recursive: true });

  const adopted = ctx.daemon.client.sendRequest('session.adopt', {
    session: sessionID,
    cols: 80,
    rows: 24,
  });

  await adopted.catch(() => null);

  const listed = await ctx.daemon.client.sendRequest('session.list');

  expect(adopted).rejects.toMatchObject({
    code: 'bad_args',
    message: `plugin folder '${ctx.folder}' does not exist`,
  });

  expect(ctx.headless.runs.map((run) => run.stopped)).toStrictEqual([false]);

  expect(listed['sessions']).toMatchObject([
    { id: sessionID, mode: 'headless', alive: true, state: 'working' },
  ]);
});

test('it keeps the terminal of a session whose eject is refused for a plugin folder that is gone', async () => {
  const ctx = await setupTest().startPluginDirsDaemon();

  const spawned = await ctx.daemon.client.sendRequest('session.spawn', {
    cwd: ctx.daemon.directory,
    resume: 'sess-123',
    pluginDirs: ['~/plugins/band'],
    cols: 80,
    rows: 24,
  });

  const sessionID = toSessionID(String(getRecord(spawned, 'session')['id']));

  rmSync(ctx.folder, { recursive: true });

  const ejected = ctx.daemon.client.sendRequest('session.eject', {
    session: sessionID,
    prompt: 'keep going',
  });

  await ejected.catch(() => null);

  const listed = await ctx.daemon.client.sendRequest('session.list');

  expect(ejected).rejects.toMatchObject({
    code: 'bad_args',
    message: `plugin folder '${ctx.folder}' does not exist`,
  });

  expect(listed['sessions']).toMatchObject([{ id: sessionID, mode: 'pty', alive: true }]);
});

test('it refuses the next headless turn from session input once its plugin folder is gone', async () => {
  const ctx = await setupTest().startPluginDirsDaemon();

  const spawned = await ctx.daemon.client.sendRequest('session.spawn', {
    cwd: ctx.daemon.directory,
    resume: 'sess-123',
    pluginDirs: ['~/plugins/band'],
    cols: 80,
    rows: 24,
  });

  const sessionID = toSessionID(String(getRecord(spawned, 'session')['id']));

  await ctx.daemon.client.sendRequest('session.eject', {
    session: sessionID,
    prompt: 'keep going',
  });

  ctx.scheduler.runTimer(4000);

  const run = await ctx.headless.waitForRun(0);

  run.events.onDone('wrapped up cleanly');

  rmSync(ctx.folder, { recursive: true });

  const input = ctx.daemon.client.sendRequest('session.input', {
    session: sessionID,
    data: 'next task\n',
  });

  await input.catch(() => null);

  expect(input).rejects.toMatchObject({
    code: 'bad_args',
    message: `plugin folder '${ctx.folder}' does not exist`,
  });

  expect(ctx.headless.runs).toHaveLength(1);
});

test('it refuses to eject a session that never reported an agent session id', async () => {
  const ctx = await setupTest().startHeadlessDaemon();

  const spawned = await ctx.daemon.client.sendRequest('session.spawn', {
    cwd: ctx.daemon.directory,
    name: 'no-id',
    cols: 80,
    rows: 24,
  });

  expect(
    ctx.daemon.client.sendRequest('session.eject', {
      session: getRecord(spawned, 'session')['id'],
    }),
  ).rejects.toMatchObject({ code: 'no_such_session' });
});

test('it reports eject as unsupported without a headless runner', async () => {
  const daemon = await startTestDaemon({
    prefix: 'atc-headless-',
    options: () => ({ adapter: buildMockAgentAdapter() }),
  });

  const spawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    name: 'handoff',
    resume: 'sess-123',
    cols: 80,
    rows: 24,
  });

  expect(
    daemon.client.sendRequest('session.eject', { session: getRecord(spawned, 'session')['id'] }),
  ).rejects.toMatchObject({ code: 'unsupported' });
});

test('it refuses to eject a grok session', async () => {
  const headless = buildStubHeadlessRunner();

  const daemon = await startTestDaemon({
    prefix: 'atc-headless-',
    options: (paths) => ({
      adapter: buildMockAgentAdapter({ headlessRunner: headless.runner }),
      adapters: [
        createGrokAdapter(
          getAgentEntry(
            parseConfig(SHIPPED_HARNESS_PLUGINS, {
              agents: { grok: { bin: 'bash', args: ['-c', 'sleep 30'] } },
            }),
            'grok',
          ),
          join(paths.directory, 'grok-home'),
        ),
      ],
    }),
  });

  const spawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    name: 'grok-handoff',
    agent: 'grok',
    resume: 'grok-sess-1',
    cols: 80,
    rows: 24,
  });

  expect(
    daemon.client.sendRequest('session.eject', { session: getRecord(spawned, 'session')['id'] }),
  ).rejects.toMatchObject({
    code: 'unsupported',
    message: "this session's agent has no headless handoff",
  });
});

test('it starts no headless run for a refused grok eject', async () => {
  const headless = buildStubHeadlessRunner();
  const scheduler = buildStubTimeoutScheduler();

  const daemon = await startTestDaemon({
    prefix: 'atc-headless-',
    options: (paths) => ({
      adapter: buildMockAgentAdapter({ headlessRunner: headless.runner }),
      adapters: [
        createGrokAdapter(
          getAgentEntry(
            parseConfig(SHIPPED_HARNESS_PLUGINS, {
              agents: { grok: { bin: 'bash', args: ['-c', 'sleep 30'] } },
            }),
            'grok',
          ),
          join(paths.directory, 'grok-home'),
        ),
      ],
      scheduleEjectSettle: scheduler.schedule,
    }),
  });

  const grok = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    name: 'grok-handoff',
    agent: 'grok',
    resume: 'grok-sess-1',
    cols: 80,
    rows: 24,
  });

  const claude = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    name: 'handoff',
    resume: 'sess-123',
    cols: 80,
    rows: 24,
  });

  const claudeID = toSessionID(String(getRecord(claude, 'session')['id']));

  await Promise.allSettled([
    daemon.client.sendRequest('session.eject', { session: getRecord(grok, 'session')['id'] }),
  ]);

  await daemon.client.sendRequest('session.eject', { session: claudeID });

  const delays = scheduler.collectDelays();

  scheduler.runTimer(4000);

  await waitFor(() => {
    expect(headless.runs).toHaveLength(1);
  });

  expect(delays).toStrictEqual([4000]);
  expect(headless.runs.map((run) => run.request.sessionID)).toStrictEqual([claudeID]);
});

test("it stops a killed session's headless run", async () => {
  const ctx = await setupTest().startHeadlessDaemon();
  const sessionID = await ctx.spawnTerminal();

  await ctx.daemon.client.sendRequest('session.eject', { session: sessionID });

  ctx.scheduler.runTimer(4000);

  await waitFor(() => {
    expect(ctx.runs).toHaveLength(1);
  });

  await ctx.daemon.client.sendRequest('session.kill', { session: sessionID });

  const listed = await ctx.daemon.client.sendRequest('session.list');

  expect(ctx.runs.map((run) => run.stopped)).toStrictEqual([true]);
  expect(listed['sessions']).toStrictEqual([]);
});

test('it refuses input for a killed headless session', async () => {
  const ctx = await setupTest().startHeadlessDaemon();
  const sessionID = await ctx.spawnTerminal();

  await ctx.daemon.client.sendRequest('session.eject', { session: sessionID });

  ctx.scheduler.runTimer(4000);

  await waitFor(() => {
    expect(ctx.runs).toHaveLength(1);
  });

  await ctx.daemon.client.sendRequest('session.kill', { session: sessionID });

  expect(
    ctx.daemon.client.sendRequest('session.input', { session: sessionID, data: 'anything\n' }),
  ).rejects.toMatchObject({ code: 'no_such_session' });
});
