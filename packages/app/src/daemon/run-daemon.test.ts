import { expect, mock, onTestFinished, test } from 'bun:test';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { AgentEntry } from '@atc/config';
import { LOCAL_TARGET, buildDaemonStatePaths } from '@atc/config';
import { buildMockAgentEntry } from '@atc/config/test-utils/build-mock-agent-entry';
import { buildStubClock } from '@atc/core/test-utils/build-stub-clock';
import { buildStubTimeoutScheduler } from '@atc/core/test-utils/build-stub-timeout-scheduler';
import { getRecord } from '@atc/core/test-utils/get-record';
import { getString } from '@atc/core/test-utils/get-string';
import type { RestoreSettled } from '@atc/daemon';
import { buildStubHarnessAdapter } from '@atc/daemon/test-utils/build-stub-harness-adapter';
import { buildStubHeadlessTurns } from '@atc/daemon/test-utils/build-stub-headless-turns';
import type { StubMemoryHarness } from '@atc/daemon/test-utils/build-stub-memory-provider';
import { buildStubTargets } from '@atc/daemon/test-utils/build-stub-targets';
import { createStubFailingAgentAdapter } from '@atc/daemon/test-utils/create-stub-failing-agent-adapter';
import { startStubTap } from '@atc/daemon/test-utils/start-stub-tap';
import type { TestDaemonConfig } from '@atc/daemon/test-utils/start-test-daemon';
import { createStubExecutionProvider } from '@atc/execution-local/test-utils/create-stub-execution-provider';
import { createStubSoftKillProvider } from '@atc/execution-local/test-utils/create-stub-soft-kill-provider';
import { createClaudeAdapter } from '@atc/harness-claude';
import { buildRecordedClaudeStream } from '@atc/harness-claude/test-utils/build-recorded-claude-stream';
import { createCodexAdapter } from '@atc/harness-codex';
import { buildRecordedCodexStream } from '@atc/harness-codex/test-utils/build-recorded-codex-stream';
import { createGrokAdapter } from '@atc/harness-grok';
import { createPiAdapter } from '@atc/harness-pi';
import { createPiSessionStore } from '@atc/harness-pi/store';
import { createStubPiHost } from '@atc/harness-pi/test-utils/create-stub-pi-host';
import type { StubPiStep } from '@atc/harness-pi/test-utils/create-stub-pi-host';
import type { AgentAdapter } from '@atc/plugin-api';
import { buildMockAgentAdapter } from '@atc/plugin-api/test-utils/build-mock-agent-adapter';
import { buildMockAuthProfile } from '@atc/plugin-api/test-utils/build-mock-auth-profile';
import { buildMockHostServices } from '@atc/plugin-api/test-utils/build-mock-host-services';
import { buildMockTurnUsage } from '@atc/plugin-api/test-utils/build-mock-turn-usage';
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
import { registerTestCleanup, updateEnv, waitFor } from '@zgeoff/testing';
import { createStubBin } from '@zgeoff/testing/bin';
import { createTempDir } from '@zgeoff/testing/fs';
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
    startClaudeDaemon: (claudeBin: string) =>
      startTestDaemon({
        prefix: 'atc-headless-claude-',
        options: (paths) => ({
          adapter: createClaudeAdapter(
            buildMockAgentEntry({ id: 'claude', bin: claudeBin }),
            { authProfiles: new Map() },
            buildMockHostServices(),
            {
              stateDir: join(paths.directory, 'state'),
              homeDir: join(paths.directory, 'home'),
              bridgeTarget: join(paths.directory, 'atc-bridge'),
            },
          ),
        }),
      }),
    startCodexDaemon: (codexBin: string) =>
      startTestDaemon({
        prefix: 'atc-headless-codex-',
        options: (paths) => ({
          adapter: createCodexAdapter(
            buildMockAgentEntry({ id: 'codex', kind: 'codex', bin: codexBin }),
            undefined,
            undefined,
            join(paths.directory, 'state'),
          ),
        }),
      }),

    // A stand-in codex that prints a recorded stream, and keeps the Codex home and the output
    // schema file each of its turns started with.
    createStubCodex: (stream: readonly string[]) => {
      const bin = createTempDir('atc-headless-codex-bin-').path;
      const streamPath = join(bin, 'stream.jsonl');

      writeFileSync(streamPath, `${stream.join('\n')}\n`);

      const codex = createStubBin(bin, 'codex', {
        script: [
          '#!/bin/sh',
          'cat > /dev/null',
          `printf '%s\\n' "$CODEX_HOME" >> '${bin}/homes.txt'`,
          'previous=""',
          'for arg in "$@"; do',
          `  if [ "$previous" = --output-schema ]; then cat "$arg" > '${bin}/schema.json'; fi`,
          '  previous="$arg"',
          'done',
          `cat '${streamPath}'`,
          '',
        ].join('\n'),
      });

      return {
        path: codex.path,
        readHomes: () => readFileSync(join(bin, 'homes.txt'), 'utf8').trim().split('\n'),
        readSchema: (): unknown => JSON.parse(readFileSync(join(bin, 'schema.json'), 'utf8')),
      };
    },
    startGrokStubDaemon: () =>
      startStubAgentDaemon({
        agents: (bins) => ({ claude: { bin: bins.claude }, grok: { bin: bins.grok } }),
      }),
    startLogDaemon: (agent: Partial<AgentAdapter>) =>
      startTestDaemon({
        prefix: 'atc-export-',
        options: () => ({
          adapter: buildMockAgentAdapter({
            planSpawn: () => ({ bin: 'sleep', args: ['30'] }),
            ...agent,
          }),
        }),
      }),
    writeFiles: (root: string, files: Readonly<Record<string, string>>) => {
      for (const [name, text] of Object.entries(files)) {
        mkdirSync(dirname(join(root, name)), { recursive: true });
        writeFileSync(join(root, name), text);
      }
    },
    listArchive: async (directory: string, exported: unknown): Promise<string[]> => {
      const archive = join(directory, 'export.tar.gz');
      const data = getString(getRecord({ exported }, 'exported'), 'data');

      writeFileSync(archive, Buffer.from(data, 'base64'));

      const listed = Bun.spawn(['tar', '-tzf', archive], { stdout: 'pipe' });

      const names = await new Response(listed.stdout).text();

      await listed.exited;

      return names
        .split('\n')
        .filter((name) => name !== '' && !name.endsWith('/'))
        .toSorted();
    },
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
      const headless = buildStubHeadlessTurns();
      const scheduler = buildStubTimeoutScheduler();

      const daemon = await startTestDaemon({
        prefix: 'atc-headless-',
        options: () => ({
          adapter: buildMockAgentAdapter({ headless: headless.headless }),
          startProcess: headless.startProcess,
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
        turns: headless.turns,
        waitForTurn: headless.waitForTurn,
        scheduler,
        spawnTerminal,
      };
    },

    // A daemon whose pi agent runs a stand-in pi host, with a scripted model, against the store
    // the daemon serves for each session. The entry signs in through a key helper, or through the
    // `claude` profile when the test names it.
    startPiDaemon: async (
      turns: Readonly<Record<number, readonly StubPiStep[]>>,
      entry?: Partial<AgentEntry>,
    ) => {
      const stateDir = createTempDir('atc-pi-state-').path;
      const host = createStubPiHost(stateDir, turns);
      const store = createPiSessionStore({ stateDir, idleMs: 60_000 });

      const claude = buildMockAuthProfile({
        name: 'claude',
        host: 'api.anthropic.com',
        header: 'authorization',
        scheme: 'bearer',
      });

      const daemon = await startTestDaemon({
        prefix: 'atc-pi-',
        options: () => ({
          adapter: createPiAdapter(
            buildMockAgentEntry({
              id: 'pi',
              kind: 'pi',
              args: [...host.args],
              model: 'anthropic/claude-test',
              ...(entry ?? { apiKeyHelper: "printf 'sk-ant-api03-%s' helper-key" }),
            }),
            host.atcArgv,
            new Map([['claude', claude]]),
            store.readTranscript,
          ),
          sessionStores: [store],
        }),
      });

      const readTurn = (session: string, turn: number) =>
        waitFor(async () => {
          const answer = await daemon.client.sendRequest('session.get', { session, turn });

          expect(getRecord(answer, 'turn')['state']).toBe('ended');

          return getRecord(answer, 'turn')['end'];
        });

      return {
        daemon,
        getStoreFolder: (session: string) => join(stateDir, 'pi', session),
        spawn: async (prompt: string) => {
          const spawned = await daemon.client.sendRequest('session.spawn', {
            cwd: daemon.directory,
            agent: 'pi',
            mode: 'headless',
            prompt,
          });

          return getString(getRecord(spawned, 'session'), 'id');
        },
        submit: (session: string, text: string) =>
          daemon.client.sendRequest('session.submit', { session, text }),
        readTranscript: (session: string) =>
          daemon.client.sendRequest('session.readFull', { session, limit: 100 }),
        readTurn,
        waitForHang: (turn: number) =>
          waitFor(() => {
            expect(host.probeHang(turn)).toBeTrue();
          }),
      };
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
      'session.headless',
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

  const run = await ctx.waitForTurn(0);

  run.writeReading({
    kind: 'end',
    end: {
      kind: 'result',
      result: 'all green',
      output: null,
      usage: buildMockTurnUsage(),
    },
  });

  run.exit(0);

  const finished = await ctx.daemon.client.sendRequest('events.read', {
    cursor: started['cursor'],
    waitMs: 5000,
  });

  expect(finished['events']).toStrictEqual([
    expect.objectContaining({ session: sessionID, kind: 'done', detail: 'all green' }),
    expect.objectContaining({
      session: sessionID,
      kind: 'turn.ended',
      turn: 1,
      end: expect.objectContaining({ kind: 'result', result: 'all green' }),
    }),
  ]);
});

test('it ends the running turn of a killed headless session as stopped, and keeps the session exited', async () => {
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

  const run = await ctx.waitForTurn(0);

  await ctx.daemon.client.sendRequest('session.kill', { session: sessionID, stopOnly: true });

  const stopped = await ctx.daemon.client.sendRequest('events.read', {
    cursor: started['cursor'],
    waitMs: 5000,
  });

  const listed = await ctx.daemon.client.sendRequest('session.list');

  expect({ events: stopped['events'], killed: run.isKilled() }).toStrictEqual({
    events: [
      expect.objectContaining({
        session: sessionID,
        kind: 'error',
        detail: 'headless turn stopped: the turn was stopped',
      }),
      expect.objectContaining({
        session: sessionID,
        kind: 'turn.ended',
        turn: 1,
        end: { kind: 'failed', reason: 'stopped', detail: 'the turn was stopped', usage: null },
      }),
    ],
    killed: true,
  });

  expect(listed).toMatchObject({ sessions: [{ id: sessionID, state: 'exited' }] });
});

test('it ends the running turn of a headless session that a kill removes as stopped', async () => {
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

  const run = await ctx.waitForTurn(0);

  await ctx.daemon.client.sendRequest('session.kill', { session: sessionID });

  const stopped = await ctx.daemon.client.sendRequest('events.read', {
    cursor: started['cursor'],
    waitMs: 5000,
  });

  const listed = await ctx.daemon.client.sendRequest('session.list');

  expect({ events: stopped['events'], killed: run.isKilled() }).toStrictEqual({
    events: [
      expect.objectContaining({
        session: sessionID,
        kind: 'error',
        detail: 'headless turn stopped: the turn was stopped',
      }),
      expect.objectContaining({
        session: sessionID,
        kind: 'turn.ended',
        turn: 1,
        end: { kind: 'failed', reason: 'stopped', detail: 'the turn was stopped', usage: null },
      }),
    ],
    killed: true,
  });

  expect(listed).toMatchObject({ sessions: [] });
});

test("it exports a Claude session's log, subagent logs and tool results, and none of Claude's own files", async () => {
  const ctx = setupTest();
  const home = createTempDir('atc-claude-home-').path;
  const agent = '6f1c2a3b-4d5e-4f60-8a7b-9c0d1e2f3a4b';

  updateEnv('CLAUDE_CONFIG_DIR', home);

  ctx.writeFiles(home, {
    '.credentials.json': '{"token":"t-1"}',
    'settings.json': '{}',
    [`projects/-tmp-work/${agent}.jsonl`]: '{"type":"user"}\n',
    [`projects/-tmp-work/${agent}/subagents/agent-a1.jsonl`]: '{"type":"user"}\n',
    [`projects/-tmp-work/${agent}/tool-results/toolu_01ABC.txt`]: 'output',
    [`projects/-tmp-work/${agent}/tool-results/toolu_bdrk_01KeYabc.json`]: '[]',
    [`projects/-tmp-work/${agent}/tool-results/api-key.json`]: '{"key":"k-1"}',
    [`projects/-tmp-work/${agent}/settings.json`]: '{}',
    'projects/-tmp-work/0a0b0c0d-1e1f-4a2b-8c3d-4e5f6a7b8c9d.jsonl': '{"type":"user"}\n',
  });

  const claude = createClaudeAdapter(
    buildMockAgentEntry({ id: 'claude' }),
    { authProfiles: new Map() },
    buildMockHostServices(),
  );

  const daemon = await ctx.startLogDaemon({
    ...(claude.logFiles === undefined ? {} : { logFiles: claude.logFiles }),
    takesSessionID: true,
  });

  const spawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    resume: agent,
    cols: 80,
    rows: 24,
  });

  const exported = await daemon.client.sendRequest('session.export', {
    session: getString(getRecord(spawned, 'session'), 'id'),
  });

  const names = await ctx.listArchive(daemon.directory, exported);

  expect(names).toStrictEqual([
    `${agent}.jsonl`,
    `${agent}/subagents/agent-a1.jsonl`,
    `${agent}/tool-results/toolu_01ABC.txt`,
    `${agent}/tool-results/toolu_bdrk_01KeYabc.json`,
  ]);
});

test("it exports a Codex session's rollout log and none of Codex's own files", async () => {
  const ctx = setupTest();
  const home = createTempDir('atc-codex-home-').path;
  const agent = '7a8b9c0d-1e2f-4a3b-8c4d-5e6f7a8b9c0d';

  ctx.writeFiles(home, {
    'auth.json': '{"token":"t-1"}',
    'config.toml': 'model = "m"',
    [`sessions/2026/12/04/rollout-2026-12-04T10-00-00-${agent}.jsonl`]: '{"type":"session_meta"}\n',
    'sessions/2026/12/04/rollout-2026-12-04T11-00-00-0a0b0c0d-1e1f-4a2b-8c3d-4e5f6a7b8c9d.jsonl':
      '{"type":"session_meta"}\n',
  });

  const codex = createCodexAdapter(buildMockAgentEntry({ id: 'codex' }), undefined, home);

  const daemon = await ctx.startLogDaemon({
    ...(codex.logFiles === undefined ? {} : { logFiles: codex.logFiles }),
    planHookEvents: () => ({
      events: [{ kind: 'started', agentSessionID: toAgentSessionID(agent) }],
    }),
  });

  const spawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    cols: 80,
    rows: 24,
  });

  const session = getString(getRecord(spawned, 'session'), 'id');

  await daemon.sendHookLines({ atcId: session, event: 'SessionStart', payload: {} });

  const exported = await waitFor(() => daemon.client.sendRequest('session.export', { session }));
  const names = await ctx.listArchive(daemon.directory, exported);

  expect(names).toStrictEqual([`rollout-2026-12-04T10-00-00-${agent}.jsonl`]);
});

test("it exports a Codex session's archived and compressed rollout log", async () => {
  const ctx = setupTest();
  const home = createTempDir('atc-codex-home-').path;
  const agent = '7a8b9c0d-1e2f-4a3b-8c4d-5e6f7a8b9c0d';

  ctx.writeFiles(home, {
    'auth.json': '{"token":"t-1"}',
    [`archived_sessions/rollout-2026-12-04T10-00-00-${agent}.jsonl.zst`]: 'zstd bytes',
  });

  const codex = createCodexAdapter(buildMockAgentEntry({ id: 'codex' }), undefined, home);

  const daemon = await ctx.startLogDaemon({
    ...(codex.logFiles === undefined ? {} : { logFiles: codex.logFiles }),
    planHookEvents: () => ({
      events: [{ kind: 'started', agentSessionID: toAgentSessionID(agent) }],
    }),
  });

  const spawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    cols: 80,
    rows: 24,
  });

  const session = getString(getRecord(spawned, 'session'), 'id');

  await daemon.sendHookLines({ atcId: session, event: 'SessionStart', payload: {} });

  const exported = await waitFor(() => daemon.client.sendRequest('session.export', { session }));
  const names = await ctx.listArchive(daemon.directory, exported);

  expect(names).toStrictEqual([`rollout-2026-12-04T10-00-00-${agent}.jsonl.zst`]);
});

test('it ends a headless Claude turn on the local target with the structured output and usage its process printed', async () => {
  const ctx = setupTest();
  const bin = createTempDir('atc-headless-claude-bin-');
  const streamPath = join(bin.path, 'stream.jsonl');

  writeFileSync(streamPath, `${buildRecordedClaudeStream('result').join('\n')}\n`);

  const claude = createStubBin(bin.path, 'claude', {
    script: `#!/bin/sh\ncat > /dev/null\ncat '${streamPath}'\n`,
  });

  const daemon = await ctx.startClaudeDaemon(claude.path);

  const spawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    mode: 'headless',
    prompt: 'what is two plus two',
    outputSchema: {
      type: 'object',
      properties: { answer: { type: 'number' } },
      required: ['answer'],
    },
  });

  const session = getString(getRecord(spawned, 'session'), 'id');

  const got = await waitFor(async () => {
    const answer = await daemon.client.sendRequest('session.get', { session, turn: 1 });

    expect(getRecord(answer, 'turn')['state']).toBe('ended');

    return answer;
  });

  expect(getRecord(got, 'turn')['end']).toStrictEqual({
    kind: 'result',
    result: '{"answer":4}',
    output: { answer: 4 },
    usage: {
      inputTokens: 2,
      outputTokens: 52,
      cacheReadTokens: 0,
      cacheWriteTokens: 120_857,
      costUsd: 0.120988,
      turns: 2,
      durationMs: expect.any(Number),
      models: {
        'claude-haiku-5-5': {
          inputTokens: 2,
          outputTokens: 52,
          cacheReadTokens: 0,
          cacheWriteTokens: 120_857,
          costUsd: 0.120988,
          turns: null,
          durationMs: expect.any(Number),
          models: {},
        },
      },
    },
  });
});

test("it runs a headless Grok turn with the spawn's model, effort, tools and permission mode, and its skills in the session's Grok home", async () => {
  const bin = createTempDir('atc-headless-grok-bin-').path;
  const skill = join(createTempDir('atc-headless-grok-skill-').path, 'release-notes');

  mkdirSync(join(skill, 'scripts'), { recursive: true });
  writeFileSync(join(skill, 'SKILL.md'), '---\nname: release-notes\n---\nWrite the notes.\n');
  writeFileSync(join(skill, 'scripts', 'collect.sh'), '#!/bin/sh\necho notes\n', { mode: 0o755 });

  const grok = createStubBin(bin, 'grok', {
    script: [
      '#!/bin/sh',
      'cat > /dev/null',
      `printf '%s\\n' "$@" > '${bin}/args.txt'`,
      `cat "$GROK_HOME/skills/release-notes/SKILL.md" > '${bin}/skill.txt'`,
      `[ -x "$GROK_HOME/skills/release-notes/scripts/collect.sh" ] && echo executable > '${bin}/mode.txt'`,
      `printf '%s\\n' '{"type":"result","subtype":"success","is_error":false,"duration_ms":10,"duration_api_ms":8,"num_turns":1,"result":"ok","stop_reason":"end_turn","total_cost_usd":0,"usage":{"input_tokens":1,"output_tokens":1,"cache_read_input_tokens":0,"cache_creation_input_tokens":0},"modelUsage":{},"session_id":"019a5b3c-7d1e-7f20-8a4b-2c6d8e0f1a3b","uuid":"u-1"}'`,
      '',
    ].join('\n'),
  });

  const daemon = await startTestDaemon({
    prefix: 'atc-headless-grok-',
    options: (paths) => ({
      adapter: createGrokAdapter(
        buildMockAgentEntry({ id: 'grok', kind: 'grok', bin: grok.path }),
        join(paths.directory, 'owner-grok'),
        join(paths.directory, 'state'),
      ),
    }),
  });

  const spawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    agent: 'grok',
    mode: 'headless',
    prompt: 'write the notes',
    model: 'grok-code-fast',
    effort: 'high',
    tools: ['read_file', 'run_terminal_cmd'],
    permissionMode: 'acceptEdits',
    skills: [skill],
  });

  const session = getString(getRecord(spawned, 'session'), 'id');

  await waitFor(async () => {
    const answer = await daemon.client.sendRequest('session.get', { session, turn: 1 });

    expect(getRecord(answer, 'turn')['state']).toBe('ended');
  });

  expect({
    session: getRecord(spawned, 'session'),
    args: readFileSync(join(bin, 'args.txt'), 'utf8').trim().split('\n'),
    skill: readFileSync(join(bin, 'skill.txt'), 'utf8'),
    mode: readFileSync(join(bin, 'mode.txt'), 'utf8'),
  }).toMatchObject({
    session: { agent: 'grok', model: 'grok-code-fast', effort: 'high' },
    args: [
      '-m',
      'grok-code-fast',
      '--reasoning-effort',
      'high',
      '--tools',
      'read_file,run_terminal_cmd',
      '--permission-mode',
      'acceptEdits',
      '-p',
      '--output-format',
      'streaming-messages-json',
    ],
    skill: '---\nname: release-notes\n---\nWrite the notes.\n',
    mode: 'executable\n',
  });
});

test('it ends a headless Codex turn on the local target with the output and usage its process printed, after writing its schema file', async () => {
  const ctx = setupTest();
  const codex = ctx.createStubCodex(buildRecordedCodexStream('result'));

  const daemon = await ctx.startCodexDaemon(codex.path);

  const outputSchema = {
    type: 'object',
    properties: { answer: { type: 'string' }, count: { type: 'integer' } },
    required: ['answer', 'count'],
    additionalProperties: false,
  };

  const spawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    agent: 'codex',
    mode: 'headless',
    prompt: 'answer hello and seven',
    outputSchema,
  });

  const session = getString(getRecord(spawned, 'session'), 'id');

  const got = await waitFor(async () => {
    const answer = await daemon.client.sendRequest('session.get', { session, turn: 1 });

    expect(getRecord(answer, 'turn')['state']).toBe('ended');

    return answer;
  });

  expect({ end: getRecord(got, 'turn')['end'], schema: codex.readSchema() }).toStrictEqual({
    end: {
      kind: 'result',
      result: '{"answer":"hello","count":7}',
      output: { answer: 'hello', count: 7 },
      usage: {
        inputTokens: 20_139,
        outputTokens: 19,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        costUsd: null,
        turns: null,
        durationMs: expect.any(Number),
        models: {},
      },
    },
    schema: outputSchema,
  });
});

test('it runs two headless Codex sessions under two Codex homes', async () => {
  const ctx = setupTest();
  const codex = ctx.createStubCodex(buildRecordedCodexStream('command'));

  const daemon = await ctx.startCodexDaemon(codex.path);

  const sessions = await Promise.all(
    ['read the notes', 'read the notes again'].map(async (prompt) => {
      const spawned = await daemon.client.sendRequest('session.spawn', {
        cwd: daemon.directory,
        agent: 'codex',
        mode: 'headless',
        prompt,
      });

      return getString(getRecord(spawned, 'session'), 'id');
    }),
  );

  await waitFor(() => {
    expect(codex.readHomes()).toBeArrayOfSize(2);
  });

  expect(codex.readHomes().toSorted()).toStrictEqual(
    sessions
      .map((session) => join(daemon.directory, 'sessions', session, 'codex-session-home'))
      .toSorted(),
  );
});

test('it refuses a Codex spawn that sets tools as an unsupported operation', async () => {
  const ctx = setupTest();
  const codex = ctx.createStubCodex(buildRecordedCodexStream('result'));

  const daemon = await ctx.startCodexDaemon(codex.path);

  const spawned = daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    agent: 'codex',
    mode: 'headless',
    prompt: 'read the notes',
    tools: ['shell'],
  });

  expect(spawned).rejects.toMatchObject({ code: 'unsupported_operation' });
});

test('it runs a pi turn on the local target to a result with its usage', async () => {
  const ctx = await setupTest().startPiDaemon({ 1: [{ text: 'The parser test passes.' }] });
  const session = await ctx.spawn('Fix the parser test.');
  const end = await ctx.readTurn(session, 1);

  expect(end).toStrictEqual({
    kind: 'result',
    result: 'The parser test passes.',
    output: null,
    usage: {
      inputTokens: expect.any(Number),
      outputTokens: expect.any(Number),
      cacheReadTokens: expect.any(Number),
      cacheWriteTokens: expect.any(Number),
      costUsd: expect.any(Number),
      turns: 1,
      durationMs: expect.any(Number),
      models: { 'anthropic/claude-test': expect.any(Object) },
    },
  });
});

test('it refuses a pi spawn on the local target for an entry that signs in only through a broker', async () => {
  const ctx = await setupTest().startPiDaemon(
    { 1: [{ text: 'The parser test passes.' }] },
    { auth: { profiles: ['claude'], placeholderEnv: {} } },
  );

  expect(ctx.spawn('Fix the parser test.')).rejects.toMatchObject({
    code: 'auth_target_unsupported',
  });
});

test('it carries on a pi run whose host died mid-run on the next turn, from its last commit', async () => {
  const ctx = await setupTest().startPiDaemon({
    1: [{ tool: 'bash', args: { command: 'echo written >> notes.txt' } }, { exit: 1 }],
    2: [{ text: 'The notes are written.' }, { text: 'The notes hold one line.' }],
  });

  const session = await ctx.spawn('Write the notes.');
  const cut = await ctx.readTurn(session, 1);

  await ctx.submit(session, 'Count the lines of the notes.');

  const next = await ctx.readTurn(session, 2);

  expect({
    cut,
    next,
    notes: readFileSync(join(ctx.daemon.directory, 'notes.txt'), 'utf8'),
  }).toStrictEqual({
    cut: expect.objectContaining({ kind: 'failed', reason: 'process_lost' }),
    next: expect.objectContaining({ kind: 'result', result: 'The notes hold one line.' }),
    notes: 'written\n',
  });
});

test('it ends a pi turn that a stop cuts as stopped', async () => {
  const ctx = await setupTest().startPiDaemon({ 1: [{ hang: true }] });
  const session = await ctx.spawn('Write the notes.');

  await ctx.waitForHang(1);
  await ctx.daemon.client.sendRequest('session.kill', { session, stopOnly: true });

  const end = await ctx.readTurn(session, 1);

  expect(end).toStrictEqual({
    kind: 'failed',
    reason: 'stopped',
    detail: 'the turn was stopped',
    usage: null,
  });
});

test('it runs the next pi turn after a stop, which aborts the run the stop cut', async () => {
  const ctx = await setupTest().startPiDaemon({
    1: [{ hang: true }],
    2: [{ text: 'The notes are counted.' }],
  });

  const session = await ctx.spawn('Write the notes.');

  await ctx.waitForHang(1);
  await ctx.daemon.client.sendRequest('session.kill', { session, stopOnly: true });
  await ctx.readTurn(session, 1);
  await ctx.submit(session, 'Count the notes.');

  const next = await ctx.readTurn(session, 2);

  expect(next).toStrictEqual(
    expect.objectContaining({ kind: 'result', result: 'The notes are counted.' }),
  );
});

test("it deletes a pi session's store folder when a kill forgets the session", async () => {
  const ctx = await setupTest().startPiDaemon({ 1: [{ text: 'Done.' }] });
  const session = await ctx.spawn('Write the notes.');

  await ctx.readTurn(session, 1);
  await ctx.daemon.client.sendRequest('session.kill', { session });

  await waitFor(() => {
    expect(existsSync(ctx.getStoreFolder(session))).toBeFalse();
  });
});

test("it ends a pi tool's running command when a stop ends the turn", async () => {
  const ctx = await setupTest().startPiDaemon({
    1: [{ tool: 'bash', args: { command: 'echo $$ > command.pid; exec sleep 30' } }],
  });

  const session = await ctx.spawn('Wait for the build.');

  const pidPath = join(ctx.daemon.directory, 'command.pid');

  await waitFor(() => {
    expect(readFileSync(pidPath, 'utf8')).toEndWith('\n');
  });

  const pid = readFileSync(pidPath, 'utf8').trim();

  await ctx.daemon.client.sendRequest('session.kill', { session, stopOnly: true });
  await ctx.readTurn(session, 1);

  await waitFor(async () => {
    const ps = Bun.spawn(['ps', '-o', 'stat=', '-p', pid], { stdout: 'pipe' });

    const output = await new Response(ps.stdout).text();

    const listed = output.trim();

    expect(listed === '' || listed.startsWith('Z')).toBeTrue();
  });
});

test("it keeps the turn's token and the helper's key out of a pi tool's commands", async () => {
  const ctx = await setupTest().startPiDaemon({
    1: [{ tool: 'bash', args: { command: 'env > command.env' } }, { text: 'Listed.' }],
  });

  const session = await ctx.spawn('List the environment.');

  await ctx.readTurn(session, 1);

  const listed = readFileSync(join(ctx.daemon.directory, 'command.env'), 'utf8');

  expect({
    token: listed.includes('ATC_PI_TOKEN='),
    key: listed.includes('sk-ant-api03-helper-key'),
  }).toStrictEqual({ token: false, key: false });
});

test("it reads a pi session's transcript from the store the daemon keeps for it", async () => {
  const ctx = await setupTest().startPiDaemon({
    1: [{ text: 'The notes are written.' }],
    2: [{ text: 'The notes hold one line.' }],
  });

  const session = await ctx.spawn('Write the notes.');

  await ctx.readTurn(session, 1);
  await ctx.submit(session, 'Count the lines of the notes.');
  await ctx.readTurn(session, 2);

  const read = await ctx.readTranscript(session);

  expect(read).toStrictEqual({
    rows: [
      ['user', 'Write the notes.'],
      ['assistant', 'The notes are written.'],
      ['user', 'Count the lines of the notes.'],
      ['assistant', 'The notes hold one line.'],
    ].map(([role, text]) => ({
      thread: 'main',
      role,
      at: expect.any(Number),
      blocks: [{ type: 'text', text }],
      truncated: false,
    })),
    cursor: expect.any(String),
    more: false,
  });
});
