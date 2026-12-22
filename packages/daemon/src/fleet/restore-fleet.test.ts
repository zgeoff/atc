import { expect, mock, onTestFinished, test } from 'bun:test';
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildStubClock } from '@atc/core/test-utils/build-stub-clock';
import type { AgentAdapter } from '@atc/plugin-api';
import { buildMockAgentAdapter } from '@atc/plugin-api/test-utils/build-mock-agent-adapter';
import { runLocalCommand } from '@atc/plugin-api/test-utils/run-local-command';
import type { AdapterEvent } from '@atc/protocol';
import { buildTargetIdentity } from '@atc/store';
import type { TurnRecord } from '@atc/store';
import { buildMockFleetEntry } from '@atc/store/test-utils/build-mock-fleet-entry';
import { openTestStateStore } from '@atc/store/test-utils/open-test-state-store';
import { seedReadyMaterialization } from '@atc/store/test-utils/seed-ready-materialization';
import type { SessionID } from '@atcx/contract';
import { toAgentSessionID, toSessionID } from '@atcx/contract';
import { AtcError } from '@atcx/contract/light';
import { ignoreRejection } from '@zgeoff/std';
import { registerTestCleanup, waitFor } from '@zgeoff/testing';
import { createTempDir } from '@zgeoff/testing/fs';
import invariant from 'tiny-invariant';
import { createSessionManager } from '../sessions/create-session-manager';
import { createSessionRuntime } from '../sessions/create-session-runtime';
import type { SessionRuntime } from '../sessions/create-session-runtime';
import type { Session } from '../sessions/session';
import { startHeadlessTurn } from '../sessions/start-headless-turn';
import { buildMockExecutionTarget } from '../test-utils/build-mock-execution-target';
import { buildStubBrokeredAgentAdapter } from '../test-utils/build-stub-brokered-agent-adapter';
import { buildStubHeadlessTurns } from '../test-utils/build-stub-headless-turns';
import { buildStubLog } from '../test-utils/build-stub-log';
import { buildStubMemoryProvider } from '../test-utils/build-stub-memory-provider';
import { buildStubRestoreVMProvider } from '../test-utils/build-stub-restore-vm-provider';
import { makeQueuedAnswers } from '../test-utils/make-queued-answers';
import type { ExecutionTarget } from './build-execution-targets';
import { buildExecutionTargets } from './build-execution-targets';
import { restoreFleet } from './restore-fleet';

async function setupTest(
  config: Readonly<{ targets?: readonly ExecutionTarget[]; takesMessages?: boolean }> = {},
) {
  const temporaryDirectory = createTempDir('atc-restore-');
  const dbPath = join(temporaryDirectory.path, 'state.db');

  const store = await openTestStateStore(dbPath);

  registerTestCleanup(() => store.stop());

  const vmProvider = buildStubRestoreVMProvider({ runCommand: runLocalCommand });
  const headless = buildStubHeadlessTurns();

  const heldPrepares = new Map<string, PromiseWithResolvers<void>>();

  const held = buildStubMemoryProvider({
    kind: 'local-pty',
    prepareHost: (request) => {
      const wait = Promise.withResolvers<void>();

      heldPrepares.set(request.host, wait);

      return wait.promise;
    },
  });

  const recorder = buildStubLog();
  const statusPath = join(temporaryDirectory.path, 'status.json');

  const targets = config.targets ?? [
    {
      id: 'local',
      kind: 'local-pty',
      options: {},
      identity: buildTargetIdentity('local-pty', {}),
      provider: buildStubMemoryProvider({
        kind: 'local-pty',
        startProcess: headless.startProcess,
      }),
    },
  ];

  const manager = createSessionManager({
    legacyBrokerPlaceholders: [],
    fallback: buildMockAgentAdapter({ takesMessages: config.takesMessages === true }),
    store,
    statusPath,
    adapters: [],
    targets,
  });

  registerTestCleanup(() => {
    manager.detachAll();
  });

  const runtimes = new Map<SessionID, SessionRuntime>();

  return {
    directory: temporaryDirectory.path,
    statusPath,
    store,
    vmProvider,
    headless,
    held,
    release: (host: string) => {
      heldPrepares.get(host)?.resolve();
    },
    targets,
    manager,
    logged: recorder.lines,
    log: recorder.log,
    findRuntime: (sessionID: SessionID) => runtimes.get(sessionID),
  };
}

test('it lists every restored session under the session id its row holds', async () => {
  const ctx = await setupTest();

  await ctx.store.writeFleet([
    buildMockFleetEntry({
      sessionID: toSessionID('s-kept'),
      cwd: ctx.directory,
      agentSessionID: toAgentSessionID('c-kept'),
    }),
  ]);

  const restored = await restoreFleet({
    manager: ctx.manager,
    store: ctx.store,
    findRuntime: ctx.findRuntime,
    recordTurnEvent: () => {},
    cols: 80,
    rows: 24,
    capMs: 0,
  });

  expect(restored.restored).toBe(1);
  expect(ctx.manager.sessions.map((session) => session.id)).toStrictEqual([toSessionID('s-kept')]);
});

test('it ends the unfinished turns of a restored session as lost, with one trail event', async () => {
  const ctx = await setupTest();

  await ctx.store.writeFleet([
    buildMockFleetEntry({
      sessionID: toSessionID('s-lost'),
      cwd: ctx.directory,
      agentSessionID: toAgentSessionID('c-lost'),
      mode: 'headless',
    }),
  ]);

  await ctx.store.addTurn(toSessionID('s-lost'), { number: 1, prompt: 'review the diff' });
  await ctx.store.addTurn(toSessionID('s-lost'), { number: 2, prompt: 'fix what you find' });

  const recordTurnEvent =
    mock<(sessionID: SessionID, ev: Readonly<AdapterEvent> | null, turn: TurnRecord) => void>();

  await restoreFleet({
    manager: ctx.manager,
    store: ctx.store,
    findRuntime: ctx.findRuntime,
    recordTurnEvent,
    cols: 80,
    rows: 24,
    capMs: 0,
  });

  const end = {
    kind: 'failed',
    reason: 'process_lost',
    detail: 'the daemon restarted during the turn',
    usage: null,
  } as const;

  expect(recordTurnEvent.mock.calls).toStrictEqual([
    [
      toSessionID('s-lost'),
      {
        kind: 'error',
        message: 'headless turn process_lost: the daemon restarted during the turn',
        detail: 'headless turn process_lost: the daemon restarted during the turn',
      },
      { kind: 'ended', number: 1, end },
    ],
    [toSessionID('s-lost'), null, { kind: 'ended', number: 2, end }],
  ]);
});

test('it restores a headless session headless, with no terminal and no turn started', async () => {
  const ctx = await setupTest();

  await ctx.store.writeFleet([
    buildMockFleetEntry({
      sessionID: toSessionID('s-quiet'),
      cwd: ctx.directory,
      agentSessionID: toAgentSessionID('c-quiet'),
      mode: 'headless',
      outputSchema: { type: 'object' },
      tools: ['Read'],
    }),
  ]);

  await ctx.store.addTurn(toSessionID('s-quiet'), { number: 1, prompt: 'review the diff' });

  const restored = await restoreFleet({
    manager: ctx.manager,
    store: ctx.store,
    findRuntime: ctx.findRuntime,
    recordTurnEvent: () => {},
    cols: 80,
    rows: 24,
    capMs: 0,
  });

  const [session] = ctx.manager.sessions;

  expect(restored.restored).toBe(1);

  expect(session).toMatchObject({
    mode: 'headless',
    pty: null,
    keptHeadless: true,
    outputSchema: { type: 'object' },
    tools: ['Read'],
    lastTurn: 1,
  });

  expect(ctx.targets[0]?.provider).toMatchObject({ harnesses: [] });
});

test.each([
  { saved: 'a finished turn', kinds: ['working', 'done'] },
  { saved: 'a permission prompt', kinds: ['working', 'blocked'] },
  { saved: 'a turn still under way', kinds: ['working'] },
  { saved: 'no turn', kinds: ['started'] },
] as const)('it revives a session saved after $saved as done', async (row) => {
  const ctx = await setupTest();

  await ctx.store.writeFleet([
    buildMockFleetEntry({
      sessionID: toSessionID('s-quiet'),
      cwd: ctx.directory,
      agentSessionID: toAgentSessionID('c-quiet'),
    }),
  ]);

  for (const [index, kind] of row.kinds.entries()) {
    await ctx.store.recordEvent(
      { atcId: toSessionID('s-quiet'), event: 'Hook', payload: { session_id: 'c-quiet' } },
      { kind },
      1_700_000_000_000 + index,
    );
  }

  await restoreFleet({
    manager: ctx.manager,
    store: ctx.store,
    findRuntime: ctx.findRuntime,
    recordTurnEvent: () => {},
    cols: 80,
    rows: 24,
    capMs: 0,
  });

  expect(
    ctx.manager.sessions.map((session) => [
      session.id,
      session.mode,
      session.state,
      session.lastMsg,
    ]),
  ).toStrictEqual([['s-quiet', 'pty', 'done', 'revived']]);
});

test('it revives a listed dead session in place instead of listing its id twice', async () => {
  const ctx = await setupTest();

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
    resume: toAgentSessionID('c-1'),
  });

  await ctx.manager.writeFleet();

  session.pty?.killForced?.();

  await waitFor(() => {
    expect(session.state).toBe('exited');
  });

  const exitedPTY = session.pty;

  await restoreFleet({
    manager: ctx.manager,
    store: ctx.store,
    findRuntime: ctx.findRuntime,
    recordTurnEvent: () => {},
    cols: 80,
    rows: 24,
    capMs: 0,
  });

  expect(ctx.manager.sessions.map((x) => x.id)).toStrictEqual([session.id]);
  expect(exitedPTY).toBeNull();
  expect(session.pty).not.toBeNull();
});

test('it keeps a sub-session under the session that resumed its parent agent session', async () => {
  const ctx = await setupTest();

  const restarted = createSessionManager({
    legacyBrokerPlaceholders: [],
    fallback: buildMockAgentAdapter(),
    store: ctx.store,
    statusPath: ctx.statusPath,
    adapters: [],
    targets: ctx.targets,
  });

  registerTestCleanup(() => {
    restarted.detachAll();
  });

  // each adopted terminal fires a fleet write and the last write queues behind them,
  // so waiting for every terminal before the store closes lets none land after it
  registerTestCleanup(async () => {
    await waitFor(() => {
      expect(restarted.sessions).toSatisfyAll((session: Session) => session.pty !== null);
    });

    await restarted.writeFleet();
  });

  const parent = ctx.manager.restore(
    buildMockFleetEntry({
      sessionID: toSessionID('s-parent'),
      name: 'wrangler',
      cwd: ctx.directory,
      agentSessionID: toAgentSessionID('c-parent'),
      exited: true,
    }),
  );

  const child = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
    resume: toAgentSessionID('c-child'),
    namedBy: 'user',
    agent: 'claude',
    parent: parent.id,
  });

  const resumed = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'wrangler',
    prompt: '',
    cols: 80,
    rows: 24,
    resume: toAgentSessionID('c-parent'),
  });

  await ctx.manager.writeFleet();

  await restoreFleet({
    manager: restarted,
    store: ctx.store,
    findRuntime: ctx.findRuntime,
    recordTurnEvent: () => {},
    cols: 80,
    rows: 24,
    capMs: 0,
  });

  const restoredChild = restarted.sessions.find((session) => session.id === child.id);

  expect(restoredChild?.parent).toBe(resumed.id);
});

test('it keeps a sub-session under a sub-session that resumed their parent agent session', async () => {
  const ctx = await setupTest();

  const restarted = createSessionManager({
    legacyBrokerPlaceholders: [],
    fallback: buildMockAgentAdapter(),
    store: ctx.store,
    statusPath: ctx.statusPath,
    adapters: [],
    targets: ctx.targets,
  });

  registerTestCleanup(() => {
    restarted.detachAll();
  });

  // each adopted terminal fires a fleet write and the last write queues behind them,
  // so waiting for every terminal before the store closes lets none land after it
  registerTestCleanup(async () => {
    await waitFor(() => {
      expect(restarted.sessions).toSatisfyAll((session: Session) => session.pty !== null);
    });

    await restarted.writeFleet();
  });

  const parent = ctx.manager.restore(
    buildMockFleetEntry({
      sessionID: toSessionID('s-parent'),
      name: 'wrangler',
      cwd: ctx.directory,
      agentSessionID: toAgentSessionID('c-parent'),
      exited: true,
    }),
  );

  const child = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
    resume: toAgentSessionID('c-child'),
    namedBy: 'user',
    agent: 'claude',
    parent: parent.id,
  });

  const resumed = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'wrangler',
    prompt: '',
    cols: 80,
    rows: 24,
    resume: toAgentSessionID('c-parent'),
    namedBy: 'user',
    agent: 'claude',
    parent: parent.id,
  });

  await ctx.manager.writeFleet();

  await restoreFleet({
    manager: restarted,
    store: ctx.store,
    findRuntime: ctx.findRuntime,
    recordTurnEvent: () => {},
    cols: 80,
    rows: 24,
    capMs: 0,
  });

  const restored = restarted.sessions.map((session) => [session.id, session.parent]);

  expect(restored).toIncludeSameMembers([
    [child.id, resumed.id],
    [resumed.id, null],
  ]);
});

test('it restores two crossed resumes with the earlier one top-level and the later one under it', async () => {
  const ctx = await setupTest();

  const restarted = createSessionManager({
    legacyBrokerPlaceholders: [],
    fallback: buildMockAgentAdapter(),
    store: ctx.store,
    statusPath: ctx.statusPath,
    adapters: [],
    targets: ctx.targets,
  });

  registerTestCleanup(() => {
    restarted.detachAll();
  });

  // each adopted terminal fires a fleet write and the last write queues behind them,
  // so waiting for every terminal before the store closes lets none land after it
  registerTestCleanup(async () => {
    await waitFor(() => {
      expect(restarted.sessions).toSatisfyAll((session: Session) => session.pty !== null);
    });

    await restarted.writeFleet();
  });

  const first = ctx.manager.restore(
    buildMockFleetEntry({
      sessionID: toSessionID('s-p'),
      name: 'p',
      cwd: ctx.directory,
      agentSessionID: toAgentSessionID('c-a'),
      exited: true,
    }),
  );

  const second = ctx.manager.restore(
    buildMockFleetEntry({
      sessionID: toSessionID('s-q'),
      name: 'q',
      cwd: ctx.directory,
      agentSessionID: toAgentSessionID('c-b'),
      exited: true,
    }),
  );

  const resumedFirst = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'r',
    prompt: '',
    cols: 80,
    rows: 24,
    resume: toAgentSessionID('c-a'),
    namedBy: 'user',
    agent: 'claude',
    parent: second.id,
  });

  const resumedSecond = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 's',
    prompt: '',
    cols: 80,
    rows: 24,
    resume: toAgentSessionID('c-b'),
    namedBy: 'user',
    agent: 'claude',
    parent: first.id,
  });

  await ctx.manager.writeFleet();

  await restoreFleet({
    manager: restarted,
    store: ctx.store,
    findRuntime: ctx.findRuntime,
    recordTurnEvent: () => {},
    cols: 80,
    rows: 24,
    capMs: 0,
  });

  const restored = restarted.sessions.map((session) => [session.id, session.parent]);

  expect(restored).toIncludeSameMembers([
    [resumedFirst.id, null],
    [resumedSecond.id, resumedFirst.id],
  ]);
});

test('it starts no terminal for a session whose headless turn the restore ended as lost, and its next turn runs headless', async () => {
  const ctx = await setupTest();

  const planSpawn = mock<NonNullable<AgentAdapter['planSpawn']>>(() => ({
    bin: 'sleep',
    args: ['30'],
  }));

  const manager = createSessionManager({
    legacyBrokerPlaceholders: [],
    fallback: buildMockAgentAdapter({ planSpawn, headless: ctx.headless.headless }),
    store: ctx.store,
    statusPath: ctx.statusPath,
    adapters: [],
    targets: ctx.targets,
  });

  registerTestCleanup(() => {
    manager.detachAll();
  });

  await ctx.store.writeFleet([
    buildMockFleetEntry({
      sessionID: toSessionID('s-lost'),
      cwd: ctx.directory,
      agentSessionID: toAgentSessionID('c-lost'),
      mode: 'headless',
    }),
  ]);

  await ctx.store.addTurn(toSessionID('s-lost'), { number: 1, prompt: 'review the diff' });

  const first = await restoreFleet({
    manager,
    store: ctx.store,
    findRuntime: ctx.findRuntime,
    recordTurnEvent: () => {},
    cols: 80,
    rows: 24,
    capMs: 0,
    retryDelaysMs: [],
  });

  await first.settled;

  const second = await restoreFleet({
    manager,
    store: ctx.store,
    findRuntime: ctx.findRuntime,
    recordTurnEvent: () => {},
    cols: 80,
    rows: 24,
    capMs: 0,
    retryDelaysMs: [],
  });

  await second.settled;

  const runtime = createSessionRuntime();

  const started = startHeadlessTurn({
    manager,
    findRuntime: () => runtime,
    sessionID: toSessionID('s-lost'),
    number: 2,
    prompt: 'keep going',
    recordTurnEvent: () => {},
    reporterSocket: join(ctx.directory, 'reporter.sock'),
    stateDir: ctx.directory,
    onEnded: () => {},
  });

  expect({
    started,
    planSpawn: planSpawn.mock.calls.length,
    sessions: manager.sessions.map((session) => [session.id, session.mode, session.pty]),
    runs: ctx.headless.turns.length,
  }).toStrictEqual({
    started: true,
    planSpawn: 0,
    sessions: [[toSessionID('s-lost'), 'headless', null]],
    runs: 1,
  });
});

test('it records the end of a lost headless turn once across two restarts', async () => {
  const ctx = await setupTest();

  await ctx.store.writeFleet([
    buildMockFleetEntry({
      sessionID: toSessionID('s-lost'),
      cwd: ctx.directory,
      agentSessionID: toAgentSessionID('c-lost'),
      mode: 'headless',
    }),
  ]);

  await ctx.store.addTurn(toSessionID('s-lost'), { number: 1, prompt: 'review the diff' });

  const recordTurnEvent = (
    sessionID: SessionID,
    ev: Readonly<AdapterEvent> | null,
    turn: TurnRecord,
  ) => {
    ignoreRejection(
      ctx.store.recordTurnEvent(
        { atcId: sessionID, event: 'HeadlessTurn', payload: {} },
        ev,
        1_700_000_000_000,
        turn,
      ),
      'the test reads the stored turn, so a write that fails shows there',
    );
  };

  await restoreFleet({
    manager: ctx.manager,
    store: ctx.store,
    findRuntime: ctx.findRuntime,
    recordTurnEvent,
    cols: 80,
    rows: 24,
    capMs: 0,
  });

  await waitFor(async () => {
    const turn = await ctx.store.readTurn(toSessionID('s-lost'), 1);

    expect(turn?.state).toBe('ended');
  });

  const restarted = createSessionManager({
    legacyBrokerPlaceholders: [],
    fallback: buildMockAgentAdapter(),
    store: ctx.store,
    statusPath: ctx.statusPath,
    adapters: [],
    targets: ctx.targets,
  });

  registerTestCleanup(() => {
    restarted.detachAll();
  });

  await restoreFleet({
    manager: restarted,
    store: ctx.store,
    findRuntime: ctx.findRuntime,
    recordTurnEvent,
    cols: 80,
    rows: 24,
    capMs: 0,
  });

  const events = await ctx.store.readLatestEvents(10, null);

  expect(events).toStrictEqual([
    expect.objectContaining({
      atcID: 's-lost',
      kind: 'error',
      detail: 'headless turn process_lost: the daemon restarted during the turn',
    }),
    expect.objectContaining({ atcID: 's-lost', kind: 'turn.ended', turn: 1 }),
  ]);
});

test('it starts no terminal on a later restore for a session an earlier restore left without one that now runs a headless turn', async () => {
  const ctx = await setupTest();

  const planSpawn = mock<NonNullable<AgentAdapter['planSpawn']>>(() => ({
    bin: 'sleep',
    args: ['30'],
  })).mockImplementationOnce(() => {
    throw new Error('the agent CLI is missing');
  });

  const manager = createSessionManager({
    legacyBrokerPlaceholders: [],
    fallback: buildMockAgentAdapter({ planSpawn, headless: ctx.headless.headless }),
    store: ctx.store,
    statusPath: ctx.statusPath,
    adapters: [],
    targets: ctx.targets,
  });

  registerTestCleanup(() => {
    manager.detachAll();
  });

  await ctx.store.writeFleet([
    buildMockFleetEntry({
      sessionID: toSessionID('s-headless'),
      cwd: ctx.directory,
      agentSessionID: toAgentSessionID('c-headless'),
    }),
  ]);

  const first = await restoreFleet({
    manager,
    store: ctx.store,
    findRuntime: ctx.findRuntime,
    recordTurnEvent: () => {},
    cols: 80,
    rows: 24,
    capMs: 0,
    retryDelaysMs: [],
  });

  await first.settled;

  const runtime = createSessionRuntime();

  const started = startHeadlessTurn({
    manager,
    findRuntime: () => runtime,
    sessionID: toSessionID('s-headless'),
    number: 1,
    prompt: 'keep going',
    recordTurnEvent: () => {},
    reporterSocket: join(ctx.directory, 'reporter.sock'),
    stateDir: ctx.directory,
    onEnded: () => {},
  });

  invariant(started, 'the headless turn did not start');

  const restored = await restoreFleet({
    manager,
    store: ctx.store,
    findRuntime: ctx.findRuntime,
    recordTurnEvent: () => {},
    cols: 80,
    rows: 24,
    capMs: 0,
    retryDelaysMs: [],
  });

  await restored.settled;

  expect(planSpawn).toHaveBeenCalledOnce();
  expect(manager.sessions).toMatchObject([{ id: 's-headless', mode: 'headless', pty: null }]);
  expect(ctx.headless.turns.map((run) => run.isKilled())).toStrictEqual([false]);
});

test('it revives on a later restore a session an earlier restore left without a terminal whose headless turn failed to start', async () => {
  const ctx = await setupTest();

  const planSpawn = mock<NonNullable<AgentAdapter['planSpawn']>>(() => ({
    bin: 'sleep',
    args: ['30'],
  })).mockImplementationOnce(() => {
    throw new Error('the agent CLI is missing');
  });

  const manager = createSessionManager({
    legacyBrokerPlaceholders: [],
    fallback: buildMockAgentAdapter({
      planSpawn,
      headless: ctx.headless.headless,
    }),
    store: ctx.store,
    statusPath: ctx.statusPath,
    adapters: [],
    targets: ctx.targets,
  });

  registerTestCleanup(() => {
    manager.detachAll();
  });

  await ctx.store.writeFleet([
    buildMockFleetEntry({
      sessionID: toSessionID('s-headless'),
      cwd: ctx.directory,
      agentSessionID: toAgentSessionID('c-headless'),
    }),
  ]);

  const first = await restoreFleet({
    manager,
    store: ctx.store,
    findRuntime: ctx.findRuntime,
    recordTurnEvent: () => {},
    cols: 80,
    rows: 24,
    capMs: 0,
    retryDelaysMs: [],
  });

  await first.settled;

  const runtime = createSessionRuntime();

  ctx.headless.throwOnNextTurn(new Error('the settings file cannot be written'));

  expect(() =>
    startHeadlessTurn({
      manager,
      findRuntime: () => runtime,
      sessionID: toSessionID('s-headless'),
      number: 1,
      prompt: 'keep going',
      recordTurnEvent: () => {},
      reporterSocket: join(ctx.directory, 'reporter.sock'),
      stateDir: ctx.directory,
      onEnded: () => {},
    }),
  ).toThrowWithMessage(Error, 'the settings file cannot be written');

  const restored = await restoreFleet({
    manager,
    store: ctx.store,
    findRuntime: ctx.findRuntime,
    recordTurnEvent: () => {},
    cols: 80,
    rows: 24,
    capMs: 0,
    retryDelaysMs: [],
  });

  await restored.settled;

  expect(manager.sessions).toMatchObject([{ id: 's-headless', mode: 'pty', lastMsg: 'revived' }]);
});

test("it keeps a session an earlier restore left without a terminal marked unrestored when its headless turn's files fail to write", async () => {
  const headless = buildStubHeadlessTurns();
  const ended = Promise.withResolvers<void>();

  const ctx = await setupTest({
    targets: [
      {
        id: 'local',
        kind: 'local-pty',
        options: {},
        identity: buildTargetIdentity('local-pty', {}),
        provider: buildStubMemoryProvider({
          kind: 'local-pty',
          startProcess: headless.startProcess,
          transferArchive: () => Promise.reject(new Error('the disk is full')),
        }),
      },
    ],
  });

  const planSpawn = mock<NonNullable<AgentAdapter['planSpawn']>>(() => {
    throw new Error('the agent CLI is missing');
  });

  const manager = createSessionManager({
    legacyBrokerPlaceholders: [],
    fallback: buildMockAgentAdapter({ planSpawn, headless: headless.headless }),
    store: ctx.store,
    statusPath: ctx.statusPath,
    adapters: [],
    targets: ctx.targets,
  });

  registerTestCleanup(() => {
    manager.detachAll();
  });

  await ctx.store.writeFleet([
    buildMockFleetEntry({
      sessionID: toSessionID('s-headless'),
      cwd: ctx.directory,
      agentSessionID: toAgentSessionID('c-headless'),
    }),
  ]);

  const restored = await restoreFleet({
    manager,
    store: ctx.store,
    findRuntime: ctx.findRuntime,
    recordTurnEvent: () => {},
    cols: 80,
    rows: 24,
    capMs: 0,
    retryDelaysMs: [],
  });

  await restored.settled;

  headless.planFiles({ 'turn/schema.json': '{}' });

  const runtime = createSessionRuntime();

  startHeadlessTurn({
    manager,
    findRuntime: () => runtime,
    sessionID: toSessionID('s-headless'),
    number: 1,
    prompt: 'keep going',
    recordTurnEvent: () => {},
    reporterSocket: join(ctx.directory, 'reporter.sock'),
    stateDir: ctx.directory,
    onEnded: () => {
      ended.resolve();
    },
  });

  await ended.promise;

  expect(manager.isUnrestored(toSessionID('s-headless'))).toBeTrue();
});

test('it starts no terminal for a queued session whose headless turn starts while the restore waits on an earlier session', async () => {
  const ctx = await setupTest();

  const planSpawn = mock<NonNullable<AgentAdapter['planSpawn']>>(() => ({
    bin: 'sleep',
    args: ['30'],
  }));

  const manager = createSessionManager({
    legacyBrokerPlaceholders: [],
    fallback: buildMockAgentAdapter({ planSpawn, headless: ctx.headless.headless }),
    store: ctx.store,
    statusPath: ctx.statusPath,
    adapters: [],
    targets: ctx.targets,
  });

  registerTestCleanup(() => {
    manager.detachAll();
  });

  await ctx.store.writeFleet([
    buildMockFleetEntry({
      sessionID: toSessionID('s-first'),
      cwd: ctx.directory,
      agentSessionID: toAgentSessionID('c-first'),
    }),
    buildMockFleetEntry({
      sessionID: toSessionID('s-second'),
      cwd: ctx.directory,
      agentSessionID: toAgentSessionID('c-second'),
    }),
  ]);

  const firstRuntime = createSessionRuntime();

  const restored = await restoreFleet({
    manager,
    store: ctx.store,
    findRuntime: (id) => (id === toSessionID('s-first') ? firstRuntime : undefined),
    recordTurnEvent: () => {},
    cols: 80,
    rows: 24,
    capMs: 0,
    retryDelaysMs: [],
  });

  await waitFor(() => {
    expect(firstRuntime.bootWaiter).not.toBeNull();
  });

  const secondRuntime = createSessionRuntime();

  const started = startHeadlessTurn({
    manager,
    findRuntime: () => secondRuntime,
    sessionID: toSessionID('s-second'),
    number: 1,
    prompt: 'keep going',
    recordTurnEvent: () => {},
    reporterSocket: join(ctx.directory, 'reporter.sock'),
    stateDir: ctx.directory,
    onEnded: () => {},
  });

  invariant(started, 'the headless turn did not start');
  firstRuntime.bootWaiter?.();

  const outcome = await restored.settled;

  expect(outcome).toBe('finished');
  expect(planSpawn).toHaveBeenCalledOnce();

  expect(manager.sessions).toMatchObject([
    { id: 's-first', mode: 'pty' },
    { id: 's-second', mode: 'headless', pty: null, lastMsg: 'headless turn running' },
  ]);

  expect(ctx.headless.turns.map((run) => run.isKilled())).toStrictEqual([false]);
});

test('it restores sessions stored before the providers moved into packages by target id and target config revision', async () => {
  const built = buildExecutionTargets(
    [
      { id: 'local', provider: 'local-pty', options: {} },
      {
        id: 'cloud',
        provider: 'remote-vm',
        options: {
          url: 'http://vm-host.example:7070',
          tokenEnv: 'FIXTURE_IMP_TOKEN',
          image: 'atc-base',
        },
      },
    ],
    (config) => ({
      provider: buildStubMemoryProvider({ kind: config.provider }),
      problem: null,
      identityRule: new Map([
        [
          'remote-vm',
          {
            version: 'reach-v1',
            ignoredOptions: ['image', 'memoryMib', 'guestATC', 'rebindChangedAuth'],
          },
        ],
      ]).get(config.provider),
    }),
  );

  onTestFinished(async () => {
    for (const target of built.targets) {
      await target.provider?.dispose();
    }
  });

  const ctx = await setupTest({ targets: built.targets });

  await ctx.store.writeFleet([
    buildMockFleetEntry({
      sessionID: toSessionID('s-on-local'),
      cwd: ctx.directory,
      target: 'local',
      targetIdentity: 'local-pty:44136fa355b3678a',
    }),
    buildMockFleetEntry({
      sessionID: toSessionID('s-on-cloud'),
      cwd: ctx.directory,
      target: 'cloud',
      targetIdentity: 'remote-vm:reach-v1:da53ccc1b21c58a6',
      exited: true,
    }),
  ]);

  await restoreFleet({
    manager: ctx.manager,
    store: ctx.store,
    findRuntime: ctx.findRuntime,
    recordTurnEvent: () => {},
    cols: 80,
    rows: 24,
    capMs: 0,
  });

  expect(
    ctx.manager.sessions.map((session) => [
      session.id,
      session.target,
      session.targetIdentity,
      session.state,
      session.lastMsg,
    ]),
  ).toStrictEqual([
    ['s-on-local', 'local', 'local-pty:44136fa355b3678a', 'done', 'revived'],
    ['s-on-cloud', 'cloud', 'remote-vm:reach-v1:da53ccc1b21c58a6', 'exited', 'killed'],
  ]);
});

test('it refuses a stored session whose target config revision differs from the one its row was bound to', async () => {
  const built = buildExecutionTargets(
    [
      {
        id: 'cloud',
        provider: 'remote-vm',
        options: {
          url: 'http://vm-host.example:7171',
          tokenEnv: 'FIXTURE_IMP_TOKEN',
          image: 'atc-base',
        },
      },
    ],
    (config) => ({
      provider: buildStubMemoryProvider({ kind: config.provider }),
      problem: null,
      identityRule: new Map([
        [
          'remote-vm',
          {
            version: 'reach-v1',
            ignoredOptions: ['image', 'memoryMib', 'guestATC', 'rebindChangedAuth'],
          },
        ],
      ]).get(config.provider),
    }),
  );

  onTestFinished(async () => {
    for (const target of built.targets) {
      await target.provider?.dispose();
    }
  });

  const ctx = await setupTest({ targets: built.targets });

  await ctx.store.writeFleet([
    buildMockFleetEntry({
      sessionID: toSessionID('s-on-cloud'),
      cwd: ctx.directory,
      target: 'cloud',
      targetIdentity: 'remote-vm:reach-v1:da53ccc1b21c58a6',
    }),
  ]);

  await restoreFleet({
    manager: ctx.manager,
    store: ctx.store,
    findRuntime: ctx.findRuntime,
    recordTurnEvent: () => {},
    cols: 80,
    rows: 24,
    capMs: 0,
  });

  expect(
    ctx.manager.sessions.map((session) => [session.id, session.state, session.lastMsg]),
  ).toStrictEqual([['s-on-cloud', 'exited', "target 'cloud' changed"]]);
});

test('it keeps a restored session whose target changed out of the place the target has now', async () => {
  const built = buildExecutionTargets(
    [
      {
        id: 'cloud',
        provider: 'remote-vm',
        options: { url: 'https://new.example.dev', tokenEnv: 'FIXTURE_IMP_TOKEN' },
      },
    ],
    (config) => ({
      provider: buildStubMemoryProvider({ kind: config.provider }),
      problem: null,
      identityRule: { version: 'reach-v1', ignoredOptions: [] },
      placeParts: {
        scope: 'shared',
        version: 'place-v1',
        parts: { url: 'https://new.example.dev' },
      },
    }),
  );

  onTestFinished(async () => {
    for (const target of built.targets) {
      await target.provider?.dispose();
    }
  });

  const ctx = await setupTest({ targets: built.targets });

  await ctx.store.writeFleet([
    buildMockFleetEntry({
      sessionID: toSessionID('s-on-cloud'),
      cwd: ctx.directory,
      target: 'cloud',
      targetIdentity: 'remote-vm:reach-v1:0123456789abcdef',
    }),
  ]);

  await restoreFleet({
    manager: ctx.manager,
    store: ctx.store,
    findRuntime: ctx.findRuntime,
    recordTurnEvent: () => {},
    cols: 80,
    rows: 24,
    capMs: 0,
  });

  const [descriptor] = ctx.manager.collectDescriptors();

  expect(descriptor?.place?.key).toMatch(
    /^daemon:[^:]+:cloud:remote-vm%3Areach-v1%3A0123456789abcdef$/u,
  );
});

test('it restores a stored session on its own target config revision after another target is added', async () => {
  const built = buildExecutionTargets(
    [
      { id: 'local', provider: 'local-pty', options: {} },
      {
        id: 'spare',
        provider: 'remote-vm',
        options: { url: 'http://vm-host.example:7272', tokenEnv: 'FIXTURE_IMP_TOKEN' },
      },
    ],
    (config) => ({
      provider: buildStubMemoryProvider({ kind: config.provider }),
      problem: null,
      identityRule: new Map([
        [
          'remote-vm',
          {
            version: 'reach-v1',
            ignoredOptions: ['image', 'memoryMib', 'guestATC', 'rebindChangedAuth'],
          },
        ],
      ]).get(config.provider),
    }),
  );

  onTestFinished(async () => {
    for (const target of built.targets) {
      await target.provider?.dispose();
    }
  });

  const ctx = await setupTest({ targets: built.targets });

  await ctx.store.writeFleet([
    buildMockFleetEntry({
      sessionID: toSessionID('s-on-local'),
      cwd: ctx.directory,
      target: 'local',
      targetIdentity: 'local-pty:44136fa355b3678a',
    }),
  ]);

  await restoreFleet({
    manager: ctx.manager,
    store: ctx.store,
    findRuntime: ctx.findRuntime,
    recordTurnEvent: () => {},
    cols: 80,
    rows: 24,
    capMs: 0,
  });

  expect(
    ctx.manager.sessions.map((session) => [
      session.id,
      session.targetIdentity,
      session.state,
      session.lastMsg,
    ]),
  ).toStrictEqual([['s-on-local', 'local-pty:44136fa355b3678a', 'done', 'revived']]);
});

test('it restores the fleet with no terminal for each session whose agent is not signed in on its remote VM', async () => {
  const ctx = await setupTest();

  const manager = createSessionManager({
    legacyBrokerPlaceholders: [],
    fallback: buildMockAgentAdapter({ planAuthCheck: () => ['false'] }),
    store: ctx.store,
    statusPath: ctx.statusPath,
    adapters: [],
    targets: [
      {
        id: 'box',
        kind: 'remote-vm',
        options: {},
        identity: 'remote-vm:test',
        provider: ctx.vmProvider,
      },
    ],
  });

  registerTestCleanup(() => {
    manager.detachAll();
  });

  manager.log = ctx.log;

  await ctx.store.writeFleet([
    buildMockFleetEntry({
      sessionID: toSessionID('s-first'),
      cwd: ctx.directory,
      target: 'box',
      targetIdentity: 'remote-vm:test',
    }),
    buildMockFleetEntry({
      sessionID: toSessionID('s-second'),
      cwd: ctx.directory,
      target: 'box',
      targetIdentity: 'remote-vm:test',
    }),
  ]);

  const restored = await restoreFleet({
    manager,
    store: ctx.store,
    findRuntime: () => {},
    recordTurnEvent: () => {},
    cols: 80,
    rows: 24,
    capMs: 50,
  });

  await restored.settled;

  expect(restored.restored).toBe(2);

  expect<readonly unknown[]>(
    manager.sessions.map((session) => [session.id, session.pty !== null]),
  ).toStrictEqual([
    ['s-first', false],
    ['s-second', false],
  ]);
});

test('it logs a later session whose revive fails and leaves it without a terminal', async () => {
  const ctx = await setupTest();

  const planGuestSpawn = mock<NonNullable<AgentAdapter['planGuestSpawn']>>(() => ({
    bin: 'sleep',
    args: ['30'],
    files: {},
  }));

  planGuestSpawn
    .mockImplementationOnce(() => ({ bin: 'sleep', args: ['30'], files: {} }))
    .mockImplementationOnce(() => {
      throw new Error('no plan for s-second');
    });

  const manager = createSessionManager({
    legacyBrokerPlaceholders: [],
    fallback: buildMockAgentAdapter({ planGuestSpawn }),
    store: ctx.store,
    statusPath: ctx.statusPath,
    adapters: [],
    targets: [
      {
        id: 'box',
        kind: 'remote-vm',
        options: {},
        identity: 'remote-vm:test',
        provider: ctx.vmProvider,
      },
    ],
  });

  registerTestCleanup(() => {
    manager.detachAll();
  });

  manager.log = ctx.log;

  await ctx.store.writeFleet([
    buildMockFleetEntry({
      sessionID: toSessionID('s-first'),
      cwd: ctx.directory,
      target: 'box',
      targetIdentity: 'remote-vm:test',
    }),
    buildMockFleetEntry({
      sessionID: toSessionID('s-second'),
      cwd: ctx.directory,
      target: 'box',
      targetIdentity: 'remote-vm:test',
    }),
  ]);

  const restored = await restoreFleet({
    manager,
    store: ctx.store,
    findRuntime: () => {},
    recordTurnEvent: () => {},
    cols: 80,
    rows: 24,
    capMs: 50,
  });

  await restored.settled;

  expect(restored.restored).toBe(2);

  await waitFor(() => {
    expect<readonly unknown[]>(ctx.logged).toStrictEqual([
      expect.stringMatching(/^atc: wake of session s-first on target 'box' took /u),
      'atc could not revive session s-second (no plan for s-second)',
      'atc restored the fleet (registered 2; remote: terminals 1, attached 0, started 0, last start none)',
    ]);
  });

  expect<readonly unknown[]>(
    manager.sessions.map((session) => [session.id, session.pty !== null]),
  ).toStrictEqual([
    ['s-first', true],
    ['s-second', false],
  ]);
});

test('it logs a first session whose revive fails with a plain error and still revives the next one', async () => {
  const ctx = await setupTest();

  const planGuestSpawn = mock<NonNullable<AgentAdapter['planGuestSpawn']>>(() => ({
    bin: 'sleep',
    args: ['30'],
    files: {},
  }));

  planGuestSpawn.mockImplementationOnce(() => {
    throw new Error('no plan for s-first');
  });

  const manager = createSessionManager({
    legacyBrokerPlaceholders: [],
    fallback: buildMockAgentAdapter({ planGuestSpawn }),
    store: ctx.store,
    statusPath: ctx.statusPath,
    adapters: [],
    targets: [
      {
        id: 'box',
        kind: 'remote-vm',
        options: {},
        identity: 'remote-vm:test',
        provider: ctx.vmProvider,
      },
    ],
  });

  registerTestCleanup(() => {
    manager.detachAll();
  });

  manager.log = ctx.log;

  await ctx.store.writeFleet([
    buildMockFleetEntry({
      sessionID: toSessionID('s-first'),
      cwd: ctx.directory,
      target: 'box',
      targetIdentity: 'remote-vm:test',
    }),
    buildMockFleetEntry({
      sessionID: toSessionID('s-second'),
      cwd: ctx.directory,
      target: 'box',
      targetIdentity: 'remote-vm:test',
    }),
  ]);

  const restored = await restoreFleet({
    manager,
    store: ctx.store,
    findRuntime: () => {},
    recordTurnEvent: () => {},
    cols: 80,
    rows: 24,
    capMs: 50,
  });

  await restored.settled;

  expect(restored.restored).toBe(2);

  expect<readonly unknown[]>(
    manager.sessions.map((session) => [session.id, session.pty !== null]),
  ).toStrictEqual([
    ['s-first', false],
    ['s-second', true],
  ]);

  await waitFor(() => {
    expect<readonly unknown[]>(ctx.logged).toStrictEqual([
      'atc could not revive session s-first (no plan for s-first)',
      expect.stringMatching(/^atc: wake of session s-second on target 'box' took /u),
      'atc restored the fleet (registered 2; remote: terminals 1, attached 0, started 0, last start none)',
    ]);
  });
});

test("it lists the plugin refusal of a session on a remote target once its agent's config sets plugin folders, and still revives a local session", async () => {
  const ctx = await setupTest();

  const local = buildStubMemoryProvider({ kind: 'local-pty' });
  const remote = buildStubMemoryProvider({ kind: 'remote-vm', remote: true });

  const manager = createSessionManager({
    legacyBrokerPlaceholders: [],
    fallback: buildMockAgentAdapter({
      profile: {
        label: 'Claude',
        kind: 'claude',
        bin: 'sh',
        models: null,
        spawnOptions: {
          model: {
            supported: false,
            values: null,
            examples: [],
            default: null,
            backendEffect: null,
            note: null,
          },
          effort: {
            supported: false,
            values: null,
            examples: [],
            default: null,
            backendEffect: null,
            note: null,
          },
        },
        pluginDirs: [ctx.directory],
      },
    }),
    store: ctx.store,
    statusPath: ctx.statusPath,
    adapters: [],
    targets: [
      {
        id: 'local',
        kind: 'local-pty',
        options: {},
        identity: buildTargetIdentity('local-pty', {}),
        provider: local,
      },
      { id: 'box', kind: 'remote-vm', options: {}, identity: 'remote-vm:test', provider: remote },
    ],
  });

  registerTestCleanup(() => {
    manager.detachAll();
  });

  manager.log = ctx.log;

  await ctx.store.writeFleet([
    buildMockFleetEntry({
      sessionID: toSessionID('s-remote'),
      cwd: '/work',
      agentSessionID: toAgentSessionID('c-remote'),
      target: 'box',
      targetIdentity: 'remote-vm:test',
    }),
    buildMockFleetEntry({
      sessionID: toSessionID('s-local'),
      cwd: ctx.directory,
      agentSessionID: toAgentSessionID('c-local'),
    }),
  ]);

  const restored = await restoreFleet({
    manager,
    store: ctx.store,
    findRuntime: () => {},
    recordTurnEvent: () => {},
    cols: 80,
    rows: 24,
    capMs: 0,
    retryDelaysMs: [],
  });

  await restored.settled;

  const refusal =
    "target 'box' runs the agent on another machine, so it takes no pluginDirs; the agent's config or the spawn sets them";

  expect(manager.sessions.find((session) => session.id === toSessionID('s-remote'))).toMatchObject({
    pty: null,
    lastMsg: refusal,
    restoreRefusal: { code: 'unsupported', message: refusal },
  });

  await waitFor(() => {
    expect<readonly unknown[]>(ctx.logged).toStrictEqual([
      `atc could not revive session s-remote (${refusal})`,
      'atc restored the fleet (registered 2; local: terminals 1, attached 0, started 0, last start none; remote: terminals 0, attached 0, started 0, last start none)',
    ]);
  });

  expect(manager.sessions.find((session) => session.id === toSessionID('s-local'))).toMatchObject({
    mode: 'pty',
    pty: local.harnesses[0],
  });

  expect(remote.harnesses).toStrictEqual([]);
});

test("it lists the plugin refusal of a local session whose agent's configured plugin folder is gone", async () => {
  const ctx = await setupTest();

  const local = buildStubMemoryProvider({ kind: 'local-pty' });

  const manager = createSessionManager({
    legacyBrokerPlaceholders: [],
    fallback: buildMockAgentAdapter({
      profile: {
        label: 'Claude',
        kind: 'claude',
        bin: 'sh',
        models: null,
        spawnOptions: {
          model: {
            supported: false,
            values: null,
            examples: [],
            default: null,
            backendEffect: null,
            note: null,
          },
          effort: {
            supported: false,
            values: null,
            examples: [],
            default: null,
            backendEffect: null,
            note: null,
          },
        },
        pluginDirs: ['/nonexistent/plugins/shared'],
      },
    }),
    store: ctx.store,
    statusPath: ctx.statusPath,
    adapters: [],
    targets: [
      {
        id: 'local',
        kind: 'local-pty',
        options: {},
        identity: buildTargetIdentity('local-pty', {}),
        provider: local,
      },
    ],
  });

  registerTestCleanup(() => {
    manager.detachAll();
  });

  manager.log = ctx.log;

  await ctx.store.writeFleet([
    buildMockFleetEntry({
      sessionID: toSessionID('s-local'),
      cwd: ctx.directory,
      agentSessionID: toAgentSessionID('c-local'),
    }),
  ]);

  const restored = await restoreFleet({
    manager,
    store: ctx.store,
    findRuntime: () => {},
    recordTurnEvent: () => {},
    cols: 80,
    rows: 24,
    capMs: 0,
    retryDelaysMs: [],
  });

  await restored.settled;

  const refusal = "plugin folder '/nonexistent/plugins/shared' does not exist";

  expect(manager.sessions).toMatchObject([
    {
      id: 's-local',
      pty: null,
      lastMsg: refusal,
      restoreRefusal: { code: 'bad_args', message: refusal },
    },
  ]);

  expect(local.harnesses).toStrictEqual([]);
});

test('it lists a session as headless with the broker refusal once its agent takes the broker credential on a target that reaches no broker', async () => {
  const ctx = await setupTest();

  let isBrokered = false;

  const glm = buildStubBrokeredAgentAdapter({
    id: 'glm',
    brokerRequired: true,
    isSelected: () => isBrokered,
  });

  const local = buildStubMemoryProvider({ kind: 'local-pty' });

  const manager = createSessionManager({
    legacyBrokerPlaceholders: [],
    fallback: buildMockAgentAdapter(),
    store: ctx.store,
    statusPath: ctx.statusPath,
    adapters: [glm],
    targets: [
      {
        id: 'local',
        kind: 'local-pty',
        options: {},
        identity: buildTargetIdentity('local-pty', {}),
        provider: local,
      },
    ],
  });

  registerTestCleanup(() => {
    manager.detachAll();
  });

  await ctx.store.writeFleet([
    buildMockFleetEntry({
      sessionID: toSessionID('s-glm'),
      cwd: ctx.directory,
      agent: 'glm',
      agentSessionID: toAgentSessionID('c-glm'),
    }),
  ]);

  const recorded = await seedReadyMaterialization(
    { store: ctx.store, clock: buildStubClock(1_000_000) },
    {
      sessionID: toSessionID('s-glm'),
      target: 'local',
      directory: ctx.directory,
      sourceKind: 'path',
    },
  );

  isBrokered = true;

  const restored = await restoreFleet({
    manager,
    store: ctx.store,
    findRuntime: () => {},
    recordTurnEvent: () => {},
    cols: 80,
    rows: 24,
    capMs: 0,
    retryDelaysMs: [],
  });

  await restored.settled;

  const stored = await ctx.store.readMaterialization(toSessionID('s-glm'));

  const refusal =
    "agent 'glm' takes its credential from a credential broker, which target 'local' does not reach";

  expect(manager.sessions).toMatchObject([
    {
      id: 's-glm',
      pty: null,
      lastMsg: refusal,
      restoreRefusal: { code: 'auth_target_unsupported', message: refusal },
      workspace: {
        repoURL: 'https://example.com/acme/app.git',
        sha: '0123456789abcdef0123456789abcdef01234567',
        materializedAt: 1_000_000,
      },
    },
  ]);

  expect(stored).toStrictEqual(recorded);
  expect(local.harnesses).toStrictEqual([]);
});

test('it lists and logs the refusal of a session whose remote VM refuses it with no retry left', async () => {
  const ctx = await setupTest();

  const manager = createSessionManager({
    legacyBrokerPlaceholders: [],
    fallback: buildMockAgentAdapter(),
    store: ctx.store,
    statusPath: ctx.statusPath,
    adapters: [],
    targets: [
      {
        id: 'box',
        kind: 'remote-vm',
        options: {},
        identity: 'remote-vm:test',
        provider: ctx.vmProvider,
      },
    ],
  });

  registerTestCleanup(() => {
    manager.detachAll();
  });

  manager.log = ctx.log;

  await ctx.store.writeFleet([
    buildMockFleetEntry({
      sessionID: toSessionID('s-busy'),
      cwd: ctx.directory,
      target: 'box',
      targetIdentity: 'remote-vm:test',
    }),
  ]);

  ctx.vmProvider.refuseNextPrepare('UNAVAILABLE');

  const restored = await restoreFleet({
    manager,
    store: ctx.store,
    findRuntime: () => {},
    recordTurnEvent: () => {},
    cols: 80,
    rows: 24,
    capMs: 50,
    retryDelaysMs: [],
  });

  await restored.settled;

  const refusal = `VM ${ctx.vmProvider.getVMName('s-busy')} cannot be used: the VM host refused the lease (UNAVAILABLE)`;

  expect(manager.sessions).toMatchObject([
    { id: 's-busy', mode: 'headless', state: 'done', pty: null, lastMsg: refusal },
  ]);

  await waitFor(() => {
    expect<readonly unknown[]>(ctx.logged).toStrictEqual([
      `atc could not revive session s-busy (${refusal})`,
      'atc restored the fleet (registered 1; remote: terminals 0, attached 0, started 0, last start none)',
    ]);
  });
});

test('it revives a session on a later try once its remote VM stops refusing it', async () => {
  const ctx = await setupTest();

  const manager = createSessionManager({
    legacyBrokerPlaceholders: [],
    fallback: buildMockAgentAdapter(),
    store: ctx.store,
    statusPath: ctx.statusPath,
    adapters: [],
    targets: [
      {
        id: 'box',
        kind: 'remote-vm',
        options: {},
        identity: 'remote-vm:test',
        provider: ctx.vmProvider,
      },
    ],
  });

  registerTestCleanup(() => {
    manager.detachAll();
  });

  manager.log = ctx.log;

  await ctx.store.writeFleet([
    buildMockFleetEntry({
      sessionID: toSessionID('s-busy'),
      cwd: ctx.directory,
      target: 'box',
      targetIdentity: 'remote-vm:test',
    }),
  ]);

  ctx.vmProvider.refuseNextPrepare('UNAVAILABLE');

  const restored = await restoreFleet({
    manager,
    store: ctx.store,
    findRuntime: () => {},
    recordTurnEvent: () => {},
    cols: 80,
    rows: 24,
    capMs: 50,
    retryDelaysMs: [0],
  });

  await restored.settled;

  expect(manager.sessions).toMatchObject([{ id: 's-busy', mode: 'pty', lastMsg: 'revived' }]);

  await waitFor(() => {
    expect<readonly unknown[]>(ctx.logged).toStrictEqual([
      `atc could not revive session s-busy (VM ${ctx.vmProvider.getVMName('s-busy')} cannot be used: the VM host refused the lease (UNAVAILABLE)); trying again`,
      expect.stringMatching(/^atc: wake of session s-busy on target 'box' took /u),
      'atc restored the fleet (registered 1; remote: terminals 1, attached 0, started 0, last start none)',
    ]);
  });
});

test('it waits for the last session a round started to boot before a retry starts another', async () => {
  const ctx = await setupTest();

  const clock = buildStubClock(Date.now());
  const runtime = createSessionRuntime();

  const manager = createSessionManager({
    legacyBrokerPlaceholders: [],
    fallback: buildMockAgentAdapter(),
    store: ctx.store,
    statusPath: ctx.statusPath,
    adapters: [],
    targets: [
      {
        id: 'box',
        kind: 'remote-vm',
        options: {},
        identity: 'remote-vm:test',
        provider: ctx.vmProvider,
      },
    ],
  });

  registerTestCleanup(() => {
    manager.detachAll();
  });

  await ctx.store.writeFleet([
    buildMockFleetEntry({
      sessionID: toSessionID('s-refused'),
      cwd: ctx.directory,
      target: 'box',
      targetIdentity: 'remote-vm:test',
    }),
    buildMockFleetEntry({
      sessionID: toSessionID('s-booting'),
      cwd: ctx.directory,
      target: 'box',
      targetIdentity: 'remote-vm:test',
    }),
  ]);

  ctx.vmProvider.refuseNextPrepare('UNAVAILABLE');

  const restored = await restoreFleet({
    manager,
    store: ctx.store,
    findRuntime: (id) => (id === 's-booting' ? runtime : undefined),
    recordTurnEvent: () => {},
    cols: 80,
    rows: 24,
    capMs: 0,
    retryDelaysMs: [5000],
    clock,
  });

  await waitFor(() => {
    expect(clock.collectPending()).toStrictEqual([1000]);
  });

  clock.advance(5000);

  await waitFor(() => {
    expect(runtime.bootWaiter).toBeFunction();
  });

  const startedBeforeBoot = ctx.vmProvider.harnesses.length;

  runtime.bootWaiter?.();

  await restored.settled;

  expect(startedBeforeBoot).toBe(1);
  expect(ctx.vmProvider.harnesses).toBeArrayOfSize(2);

  expect<readonly unknown[]>(
    manager.sessions.map((session) => [session.id, session.pty !== null]),
  ).toStrictEqual([
    ['s-refused', true],
    ['s-booting', true],
  ]);
});

test('it leaves stopped a refused session a caller stops while its retry readies the remote VM', async () => {
  const ctx = await setupTest();

  const clock = buildStubClock(Date.now());

  const manager = createSessionManager({
    legacyBrokerPlaceholders: [],
    fallback: buildMockAgentAdapter(),
    store: ctx.store,
    statusPath: ctx.statusPath,
    adapters: [],
    targets: [
      {
        id: 'box',
        kind: 'remote-vm',
        options: {},
        identity: 'remote-vm:test',
        provider: ctx.vmProvider,
      },
    ],
  });

  registerTestCleanup(() => {
    manager.detachAll();
  });

  await ctx.store.writeFleet([
    buildMockFleetEntry({
      sessionID: toSessionID('s-busy'),
      cwd: ctx.directory,
      target: 'box',
      targetIdentity: 'remote-vm:test',
    }),
  ]);

  ctx.vmProvider.refuseNextPrepare('UNAVAILABLE');

  const restored = await restoreFleet({
    manager,
    store: ctx.store,
    findRuntime: () => {},
    recordTurnEvent: () => {},
    cols: 80,
    rows: 24,
    capMs: 0,
    retryDelaysMs: [5000],
    clock,
  });

  await waitFor(() => {
    expect(clock.collectPending()).toStrictEqual([1000]);
  });

  ctx.vmProvider.startPrepareHold();
  clock.advance(5000);

  await waitFor(() => {
    expect(ctx.vmProvider.countHeldPrepares()).toBe(1);
  });

  await manager.kill(toSessionID('s-busy'), true);

  ctx.vmProvider.stopPrepareHold();

  await restored.settled;

  expect(manager.sessions).toMatchObject([
    { id: 's-busy', state: 'exited', lastMsg: 'killed', pty: null },
  ]);

  expect(ctx.vmProvider.harnesses).toStrictEqual([]);
});

test('it leaves stopped a session a caller stops while a try its remote VM then refuses readies the remote VM', async () => {
  const ctx = await setupTest();

  const manager = createSessionManager({
    legacyBrokerPlaceholders: [],
    fallback: buildMockAgentAdapter(),
    store: ctx.store,
    statusPath: ctx.statusPath,
    adapters: [],
    targets: [
      {
        id: 'box',
        kind: 'remote-vm',
        options: {},
        identity: 'remote-vm:test',
        provider: ctx.vmProvider,
      },
    ],
  });

  registerTestCleanup(() => {
    manager.detachAll();
  });

  manager.log = ctx.log;

  await ctx.store.writeFleet([
    buildMockFleetEntry({
      sessionID: toSessionID('s-busy'),
      cwd: ctx.directory,
      target: 'box',
      targetIdentity: 'remote-vm:test',
    }),
  ]);

  ctx.vmProvider.refuseNextPrepare('UNAVAILABLE');
  ctx.vmProvider.startPrepareHold();

  const restoring = restoreFleet({
    manager,
    store: ctx.store,
    findRuntime: () => {},
    recordTurnEvent: () => {},
    cols: 80,
    rows: 24,
    capMs: 0,
    retryDelaysMs: [0],
  });

  await waitFor(() => {
    expect(ctx.vmProvider.countHeldPrepares()).toBe(1);
  });

  await manager.kill(toSessionID('s-busy'), true);

  ctx.vmProvider.stopPrepareHold();

  const restored = await restoring;

  await restored.settled;

  expect(manager.sessions).toMatchObject([
    { id: 's-busy', state: 'exited', lastMsg: 'killed', pty: null },
  ]);

  expect(ctx.vmProvider.harnesses).toStrictEqual([]);

  await waitFor(() => {
    expect<readonly unknown[]>(ctx.logged).toStrictEqual([
      `atc could not revive session s-busy (VM ${ctx.vmProvider.getVMName('s-busy')} cannot be used: the VM host refused the lease (UNAVAILABLE))`,
      'atc restored the fleet (registered 1; remote: terminals 0, attached 0, started 0, last start none)',
    ]);
  });
});

test('it revives on a later restore a session an earlier restore left without a terminal', async () => {
  const ctx = await setupTest();

  const manager = createSessionManager({
    legacyBrokerPlaceholders: [],
    fallback: buildMockAgentAdapter(),
    store: ctx.store,
    statusPath: ctx.statusPath,
    adapters: [],
    targets: [
      {
        id: 'box',
        kind: 'remote-vm',
        options: {},
        identity: 'remote-vm:test',
        provider: ctx.vmProvider,
      },
    ],
  });

  registerTestCleanup(() => {
    manager.detachAll();
  });

  await ctx.store.writeFleet([
    buildMockFleetEntry({
      sessionID: toSessionID('s-busy'),
      cwd: ctx.directory,
      target: 'box',
      targetIdentity: 'remote-vm:test',
    }),
  ]);

  ctx.vmProvider.refuseNextPrepare('UNAVAILABLE');

  const first = await restoreFleet({
    manager,
    store: ctx.store,
    findRuntime: () => {},
    recordTurnEvent: () => {},
    cols: 80,
    rows: 24,
    capMs: 50,
    retryDelaysMs: [],
  });

  await first.settled;

  const restored = await restoreFleet({
    manager,
    store: ctx.store,
    findRuntime: () => {},
    recordTurnEvent: () => {},
    cols: 80,
    rows: 24,
    capMs: 50,
    retryDelaysMs: [],
  });

  await restored.settled;

  expect(manager.sessions).toMatchObject([{ id: 's-busy', mode: 'pty', lastMsg: 'revived' }]);
  expect(manager.sessions).toBeArrayOfSize(1);
});

test('it never adopts a terminal for a live headless run a later restore finds listed', async () => {
  const ctx = await setupTest();

  const manager = createSessionManager({
    legacyBrokerPlaceholders: [],
    fallback: buildMockAgentAdapter(),
    store: ctx.store,
    statusPath: ctx.statusPath,
    adapters: [],
    targets: [
      {
        id: 'box',
        kind: 'remote-vm',
        options: {},
        identity: 'remote-vm:test',
        provider: ctx.vmProvider,
      },
    ],
  });

  registerTestCleanup(() => {
    manager.detachAll();
  });

  const entry = buildMockFleetEntry({
    sessionID: toSessionID('s-headless'),
    cwd: ctx.directory,
    target: 'box',
    targetIdentity: 'remote-vm:test',
  });

  await ctx.store.writeFleet([entry]);

  const first = await restoreFleet({
    manager,
    store: ctx.store,
    findRuntime: () => {},
    recordTurnEvent: () => {},
    cols: 80,
    rows: 24,
    capMs: 50,
    retryDelaysMs: [],
  });

  await first.settled;

  const [session] = manager.sessions;

  invariant(session !== undefined && session.pty !== null, 'the first restore adopted no terminal');

  manager.yankHeadless(session.id);

  const requests = ctx.vmProvider.harnesses.length;

  const restored = await restoreFleet({
    manager,
    store: ctx.store,
    findRuntime: () => {},
    recordTurnEvent: () => {},
    cols: 80,
    rows: 24,
    capMs: 50,
    retryDelaysMs: [],
  });

  await restored.settled;

  expect(ctx.vmProvider.harnesses.length - requests).toBe(0);
  expect(manager.sessions).toMatchObject([{ id: 's-headless', mode: 'headless', pty: null }]);
});

test('it restores and persists a live legacy cloud session after an image change', async () => {
  const options = { url: 'http://vm-host', image: 'new' };
  const identityRule = { version: 'reach-v1', ignoredOptions: ['image'] };
  const identity = buildTargetIdentity('remote-vm', options, identityRule);

  const ctx = await setupTest();

  const manager = createSessionManager({
    legacyBrokerPlaceholders: [],
    fallback: buildMockAgentAdapter(),
    store: ctx.store,
    statusPath: ctx.statusPath,
    adapters: [],
    targets: [
      buildMockExecutionTarget({
        id: 'cloud',
        kind: 'remote-vm',
        options,
        identity,
        identityRule,
        provider: ctx.vmProvider,
      }),
    ],
  });

  registerTestCleanup(() => {
    manager.detachAll();
  });

  const entry = buildMockFleetEntry({
    cwd: ctx.directory,
    target: 'cloud',
    targetIdentity: 'remote-vm:0123456789abcdef',
  });

  ctx.vmProvider.createHost(entry.sessionID);

  await ctx.store.writeFleet([entry]);

  const restored = await restoreFleet({
    manager,
    store: ctx.store,
    findRuntime: () => {},
    recordTurnEvent: () => {},
    cols: 80,
    rows: 24,
    capMs: 0,
  });

  await restored.settled;

  await manager.writeFleet();

  expect(restored.restored).toBe(1);

  expect(manager.sessions).toMatchObject([
    {
      id: entry.sessionID,
      targetIdentity: identity,
      state: 'done',
    },
  ]);

  expect(manager.sessions[0]?.pty?.detach).toBeFunction();

  const fleet = await ctx.store.loadFleet();

  expect(fleet).toMatchObject([{ sessionID: entry.sessionID, targetIdentity: identity }]);
  expect(ctx.vmProvider.created).toStrictEqual([]);
});

test('it keeps a cloud session usable after the image changes under a versioned binding', async () => {
  const options = { url: 'http://vm-host', image: 'new' };
  const identityRule = { version: 'reach-v1', ignoredOptions: ['image'] };
  const identity = buildTargetIdentity('remote-vm', options, identityRule);

  const ctx = await setupTest();

  const manager = createSessionManager({
    legacyBrokerPlaceholders: [],
    fallback: buildMockAgentAdapter(),
    store: ctx.store,
    statusPath: ctx.statusPath,
    adapters: [],
    targets: [
      buildMockExecutionTarget({
        id: 'cloud',
        kind: 'remote-vm',
        options,
        identity,
        identityRule,
        provider: ctx.vmProvider,
      }),
    ],
  });

  registerTestCleanup(() => {
    manager.detachAll();
  });

  const entry = buildMockFleetEntry({
    cwd: ctx.directory,
    target: 'cloud',
    targetIdentity: buildTargetIdentity(
      'remote-vm',
      { url: 'http://vm-host', image: 'old' },
      identityRule,
    ),
  });

  ctx.vmProvider.createHost(entry.sessionID);

  await ctx.store.writeFleet([entry]);

  const restored = await restoreFleet({
    manager,
    store: ctx.store,
    findRuntime: () => {},
    recordTurnEvent: () => {},
    cols: 80,
    rows: 24,
    capMs: 0,
  });

  await restored.settled;

  expect(manager.sessions).toMatchObject([{ id: entry.sessionID, state: 'done' }]);
  expect(manager.sessions[0]?.pty?.detach).toBeFunction();

  expect(
    manager.findExecutionRefusal(
      { target: 'cloud', targetIdentity: entry.targetIdentity ?? null },
      'input',
    ),
  ).toBeNull();
});

test('it leaves a missing legacy remote VM refused instead of creating a replacement', async () => {
  const options = { url: 'http://vm-host', image: 'new' };
  const identityRule = { version: 'reach-v1', ignoredOptions: ['image'] };
  const identity = buildTargetIdentity('remote-vm', options, identityRule);

  const ctx = await setupTest();

  const manager = createSessionManager({
    legacyBrokerPlaceholders: [],
    fallback: buildMockAgentAdapter(),
    store: ctx.store,
    statusPath: ctx.statusPath,
    adapters: [],
    targets: [
      buildMockExecutionTarget({
        id: 'cloud',
        kind: 'remote-vm',
        options,
        identity,
        identityRule,
        provider: ctx.vmProvider,
      }),
    ],
  });

  registerTestCleanup(() => {
    manager.detachAll();
  });

  const entry = buildMockFleetEntry({
    cwd: ctx.directory,
    target: 'cloud',
    targetIdentity: 'remote-vm:0123456789abcdef',
  });

  await ctx.store.writeFleet([entry]);

  const restored = await restoreFleet({
    manager,
    store: ctx.store,
    findRuntime: () => {},
    recordTurnEvent: () => {},
    cols: 80,
    rows: 24,
    capMs: 0,
  });

  await restored.settled;

  expect(manager.sessions).toMatchObject([
    {
      id: entry.sessionID,
      targetIdentity: 'remote-vm:0123456789abcdef',
      state: 'exited',
      pty: null,
      lastMsg: "target 'cloud' binding unverified",
    },
  ]);

  expect(ctx.vmProvider.prepared).toStrictEqual([]);
});

test('it restores a listed legacy session when its remote VM becomes reachable on a later restore', async () => {
  const options = { url: 'http://vm-host', image: 'new' };
  const identityRule = { version: 'reach-v1', ignoredOptions: ['image'] };
  const identity = buildTargetIdentity('remote-vm', options, identityRule);

  const ctx = await setupTest();

  const manager = createSessionManager({
    legacyBrokerPlaceholders: [],
    fallback: buildMockAgentAdapter(),
    store: ctx.store,
    statusPath: ctx.statusPath,
    adapters: [],
    targets: [
      buildMockExecutionTarget({
        id: 'cloud',
        kind: 'remote-vm',
        options,
        identity,
        identityRule,
        provider: ctx.vmProvider,
      }),
    ],
  });

  registerTestCleanup(() => {
    manager.detachAll();
  });

  const entry = buildMockFleetEntry({
    cwd: ctx.directory,
    target: 'cloud',
    targetIdentity: 'remote-vm:0123456789abcdef',
  });

  await ctx.store.writeFleet([entry]);

  const first = await restoreFleet({
    manager,
    store: ctx.store,
    findRuntime: () => {},
    recordTurnEvent: () => {},
    cols: 80,
    rows: 24,
    capMs: 0,
  });

  await first.settled;

  const refused = manager.sessions[0]?.lastMsg;

  ctx.vmProvider.createHost(entry.sessionID);

  const restored = await restoreFleet({
    manager,
    store: ctx.store,
    findRuntime: () => {},
    recordTurnEvent: () => {},
    cols: 80,
    rows: 24,
    capMs: 0,
  });

  await restored.settled;

  expect(refused).toBe("target 'cloud' binding unverified");

  expect(manager.sessions).toMatchObject([
    { id: entry.sessionID, targetIdentity: identity, state: 'working' },
  ]);

  expect(manager.sessions).toBeArrayOfSize(1);
  expect(manager.sessions[0]?.pty?.detach).toBeFunction();
});

test('it lists the adoption refusal in place of a stale binding refusal once the host check succeeds', async () => {
  const options = { url: 'http://vm-host', image: 'new' };
  const identityRule = { version: 'reach-v1', ignoredOptions: ['image'] };
  const identity = buildTargetIdentity('remote-vm', options, identityRule);

  const ctx = await setupTest();

  const manager = createSessionManager({
    legacyBrokerPlaceholders: [],
    fallback: buildMockAgentAdapter(),
    store: ctx.store,
    statusPath: ctx.statusPath,
    adapters: [],
    targets: [
      buildMockExecutionTarget({
        id: 'cloud',
        kind: 'remote-vm',
        options,
        identity,
        identityRule,
        provider: ctx.vmProvider,
      }),
    ],
  });

  registerTestCleanup(() => {
    manager.detachAll();
  });

  const entry = buildMockFleetEntry({
    cwd: ctx.directory,
    target: 'cloud',
    targetIdentity: 'remote-vm:0123456789abcdef',
  });

  await ctx.store.writeFleet([entry]);

  const first = await restoreFleet({
    manager,
    store: ctx.store,
    findRuntime: () => {},
    recordTurnEvent: () => {},
    cols: 80,
    rows: 24,
    capMs: 0,
  });

  await first.settled;

  ctx.vmProvider.createHost(entry.sessionID);
  ctx.vmProvider.refuseNextPrepare('LEASED');

  const restored = await restoreFleet({
    manager,
    store: ctx.store,
    findRuntime: () => {},
    recordTurnEvent: () => {},
    cols: 80,
    rows: 24,
    capMs: 0,
    retryDelaysMs: [],
  });

  await restored.settled;

  expect(manager.sessions).toMatchObject([
    {
      id: entry.sessionID,
      targetIdentity: identity,
      state: 'exited',
      lastMsg: `VM ${ctx.vmProvider.getVMName(entry.sessionID)} cannot be used: the VM host refused the lease (LEASED)`,
    },
  ]);
});

test('it starts no harness once the daemon stopped before the restore began', async () => {
  const ctx = await setupTest();

  const manager = createSessionManager({
    legacyBrokerPlaceholders: [],
    fallback: buildMockAgentAdapter(),
    store: ctx.store,
    statusPath: ctx.statusPath,
    adapters: [],
    targets: [
      {
        id: 'local',
        kind: 'local-pty',
        options: {},
        identity: buildTargetIdentity('local-pty', {}),
        provider: ctx.held,
      },
    ],
  });

  registerTestCleanup(() => {
    manager.detachAll();
  });

  await ctx.store.writeFleet([
    buildMockFleetEntry({ sessionID: toSessionID('s-a'), cwd: ctx.directory }),
    buildMockFleetEntry({ sessionID: toSessionID('s-b'), cwd: ctx.directory }),
    buildMockFleetEntry({ sessionID: toSessionID('s-c'), cwd: ctx.directory }),
  ]);

  const result = await restoreFleet({
    manager,
    store: ctx.store,
    findRuntime: ctx.findRuntime,
    recordTurnEvent: () => {},
    cols: 80,
    rows: 24,
    capMs: 0,
    isStopped: () => true,
  });

  const outcome = await result.settled;

  expect(result.restored).toBe(3);
  expect(outcome).toBe('stopped');
  expect(ctx.held.prepared.map((request) => request.host)).toStrictEqual([]);
  expect(ctx.held.harnesses).toStrictEqual([]);
});

test('it starts no harness once the daemon stops while the first one starts', async () => {
  const ctx = await setupTest();

  const manager = createSessionManager({
    legacyBrokerPlaceholders: [],
    fallback: buildMockAgentAdapter(),
    store: ctx.store,
    statusPath: ctx.statusPath,
    adapters: [],
    targets: [
      {
        id: 'local',
        kind: 'local-pty',
        options: {},
        identity: buildTargetIdentity('local-pty', {}),
        provider: ctx.held,
      },
    ],
  });

  registerTestCleanup(() => {
    manager.detachAll();
  });

  await ctx.store.writeFleet([
    buildMockFleetEntry({ sessionID: toSessionID('s-a'), cwd: ctx.directory }),
    buildMockFleetEntry({ sessionID: toSessionID('s-b'), cwd: ctx.directory }),
    buildMockFleetEntry({ sessionID: toSessionID('s-c'), cwd: ctx.directory }),
  ]);

  let stopped = false;

  const restoring = restoreFleet({
    manager,
    store: ctx.store,
    findRuntime: ctx.findRuntime,
    recordTurnEvent: () => {},
    cols: 80,
    rows: 24,
    capMs: 0,
    isStopped: () => stopped,
  });

  await waitFor(() => {
    expect(ctx.held.prepared.map((request) => request.host)).toStrictEqual(['s-a']);
  });

  stopped = true;

  ctx.release('s-a');

  const result = await restoring;
  const outcome = await result.settled;

  expect(outcome).toBe('stopped');
  expect(ctx.held.prepared.map((request) => request.host)).toStrictEqual(['s-a']);
  expect(ctx.held.harnesses).toStrictEqual([]);
});

test('it starts no harness for a queued session once the daemon stops during its start', async () => {
  const ctx = await setupTest();

  const manager = createSessionManager({
    legacyBrokerPlaceholders: [],
    fallback: buildMockAgentAdapter(),
    store: ctx.store,
    statusPath: ctx.statusPath,
    adapters: [],
    targets: [
      {
        id: 'local',
        kind: 'local-pty',
        options: {},
        identity: buildTargetIdentity('local-pty', {}),
        provider: ctx.held,
      },
    ],
  });

  registerTestCleanup(() => {
    manager.detachAll();
  });

  await ctx.store.writeFleet([
    buildMockFleetEntry({ sessionID: toSessionID('s-a'), cwd: ctx.directory }),
    buildMockFleetEntry({ sessionID: toSessionID('s-b'), cwd: ctx.directory }),
    buildMockFleetEntry({ sessionID: toSessionID('s-c'), cwd: ctx.directory }),
  ]);

  let stopped = false;

  const restoring = restoreFleet({
    manager,
    store: ctx.store,
    findRuntime: ctx.findRuntime,
    recordTurnEvent: () => {},
    cols: 80,
    rows: 24,
    capMs: 0,
    isStopped: () => stopped,
  });

  await waitFor(() => {
    expect(ctx.held.prepared.map((request) => request.host)).toStrictEqual(['s-a']);
  });

  ctx.release('s-a');

  const result = await restoring;

  await waitFor(() => {
    expect(ctx.held.prepared.map((request) => request.host)).toStrictEqual(['s-a', 's-b']);
  });

  ctx.release('s-b');

  await waitFor(() => {
    expect(ctx.held.prepared.map((request) => request.host)).toStrictEqual(['s-a', 's-b', 's-c']);
  });

  stopped = true;

  ctx.release('s-c');

  const outcome = await result.settled;

  expect(outcome).toBe('stopped');
  expect(ctx.held.harnesses.map((harness) => harness.spec.session)).toStrictEqual(['s-a', 's-b']);
});

test('it starts every local session while a remote session queued before them waits out its boot cap', async () => {
  const local = buildStubMemoryProvider({ kind: 'local-pty' });

  const remote = buildStubMemoryProvider({
    kind: 'remote-vm',
    remote: true,
    guest: { directory: '/guest/atc', atc: null },
  });

  const ctx = await setupTest({
    targets: [
      {
        id: 'local',
        kind: 'local-pty',
        options: {},
        identity: buildTargetIdentity('local-pty', {}),
        provider: local,
      },
      { id: 'box', kind: 'remote-vm', options: {}, identity: 'remote-vm:test', provider: remote },
    ],
  });

  const runtimes = new Map<SessionID, SessionRuntime>([
    [toSessionID('s-remote-1'), createSessionRuntime()],
    [toSessionID('s-remote-2'), createSessionRuntime()],
    [toSessionID('s-local-1'), createSessionRuntime()],
    [toSessionID('s-local-2'), createSessionRuntime()],
  ]);

  await ctx.store.writeFleet([
    buildMockFleetEntry({
      sessionID: toSessionID('s-remote-1'),
      cwd: '/work',
      target: 'box',
      targetIdentity: 'remote-vm:test',
    }),
    buildMockFleetEntry({
      sessionID: toSessionID('s-remote-2'),
      cwd: '/work',
      target: 'box',
      targetIdentity: 'remote-vm:test',
    }),
    buildMockFleetEntry({ sessionID: toSessionID('s-local-1'), cwd: ctx.directory }),
    buildMockFleetEntry({ sessionID: toSessionID('s-local-2'), cwd: ctx.directory }),
  ]);

  await restoreFleet({
    manager: ctx.manager,
    store: ctx.store,
    findRuntime: (id) => runtimes.get(id),
    recordTurnEvent: () => {},
    cols: 80,
    rows: 24,
    capMs: 15_000,
    retryDelaysMs: [],
    clock: buildStubClock(Date.now()),
  });

  await waitFor(() => {
    expect(runtimes.get(toSessionID('s-local-1'))?.bootWaiter).toBeFunction();
  });

  runtimes.get(toSessionID('s-local-1'))?.bootWaiter?.();

  await waitFor(() => {
    expect(local.harnesses.map((harness) => harness.spec.session)).toStrictEqual([
      's-local-1',
      's-local-2',
    ]);
  });

  expect(remote.harnesses.map((harness) => harness.spec.session)).toStrictEqual(['s-remote-1']);
});

test('it starts each of ten local sessions a second after the one before while three remote sessions ahead of them wake and wait out their boot caps', async () => {
  const clock = buildStubClock(0);
  const localSpawnsMs: number[] = [];

  const local = buildStubMemoryProvider({
    kind: 'local-pty',
    onSpawn: () => {
      localSpawnsMs.push(clock.now());
    },
  });

  const remote = buildStubMemoryProvider({
    kind: 'remote-vm',
    remote: true,
    guest: { directory: '/guest/atc', atc: null },
    prepareHost: makeQueuedAnswers([
      { kind: 'succeed-after', clock, delayMs: 10_000 },
      { kind: 'succeed-after', clock, delayMs: 10_000 },
      { kind: 'succeed-after', clock, delayMs: 10_000 },
    ]),
  });

  const ctx = await setupTest({
    targets: [
      {
        id: 'local',
        kind: 'local-pty',
        options: {},
        identity: buildTargetIdentity('local-pty', {}),
        provider: local,
      },
      { id: 'box', kind: 'remote-vm', options: {}, identity: 'remote-vm:test', provider: remote },
    ],
  });

  const remoteIDs = ['s-remote-1', 's-remote-2', 's-remote-3'].map((id) => toSessionID(id));
  const localIDs = Array.from({ length: 10 }, (_, index) => toSessionID(`s-local-${index}`));

  const runtimes = new Map<SessionID, SessionRuntime>(
    [...remoteIDs, ...localIDs].map((id) => [id, createSessionRuntime()]),
  );

  await ctx.store.writeFleet([
    ...remoteIDs.map((sessionID) =>
      buildMockFleetEntry({
        sessionID,
        cwd: '/work',
        target: 'box',
        targetIdentity: 'remote-vm:test',
      }),
    ),
    ...localIDs.map((sessionID) => buildMockFleetEntry({ sessionID, cwd: ctx.directory })),
  ]);

  ignoreRejection(
    restoreFleet({
      manager: ctx.manager,
      store: ctx.store,
      findRuntime: (id) => runtimes.get(id),
      recordTurnEvent: () => {},
      cols: 80,
      rows: 24,
      capMs: 15_000,
      retryDelaysMs: [],
      clock,
    }),
    'the test checks the restore while it runs',
  );

  for (const id of localIDs.slice(0, -1)) {
    const runtime = runtimes.get(id);

    invariant(runtime);

    await waitFor(() => {
      expect(runtime.bootWaiter).toBeFunction();
    });

    clock.advance(1000);

    runtime.startedAt = clock.now();
    runtime.bootWaiter?.();
  }

  await waitFor(() => {
    expect(localSpawnsMs).toStrictEqual([0, 1000, 2000, 3000, 4000, 5000, 6000, 7000, 8000, 9000]);
  });
});

test('it starts every local session while the remote host of a session queued before them still wakes', async () => {
  const local = buildStubMemoryProvider({ kind: 'local-pty' });
  const wake = Promise.withResolvers<void>();

  const remote = buildStubMemoryProvider({
    kind: 'remote-vm',
    remote: true,
    guest: { directory: '/guest/atc', atc: null },
    prepareHost: () => wake.promise,
  });

  const ctx = await setupTest({
    targets: [
      {
        id: 'local',
        kind: 'local-pty',
        options: {},
        identity: buildTargetIdentity('local-pty', {}),
        provider: local,
      },
      { id: 'box', kind: 'remote-vm', options: {}, identity: 'remote-vm:test', provider: remote },
    ],
  });

  await ctx.store.writeFleet([
    buildMockFleetEntry({
      sessionID: toSessionID('s-remote'),
      cwd: '/work',
      target: 'box',
      targetIdentity: 'remote-vm:test',
    }),
    buildMockFleetEntry({ sessionID: toSessionID('s-local-1'), cwd: ctx.directory }),
    buildMockFleetEntry({ sessionID: toSessionID('s-local-2'), cwd: ctx.directory }),
  ]);

  ignoreRejection(
    restoreFleet({
      manager: ctx.manager,
      store: ctx.store,
      findRuntime: ctx.findRuntime,
      recordTurnEvent: () => {},
      cols: 80,
      rows: 24,
      capMs: 15_000,
      retryDelaysMs: [],
    }),
    'the test checks the restore while it runs',
  );

  await waitFor(() => {
    expect(local.harnesses.map((harness) => harness.spec.session)).toStrictEqual([
      's-local-1',
      's-local-2',
    ]);
  });

  expect(remote.harnesses).toStrictEqual([]);
});

test('it retries a refused local session while a remote session queued before it still wakes', async () => {
  const clock = buildStubClock(0);

  const local = buildStubMemoryProvider({
    kind: 'local-pty',
    prepareHost: makeQueuedAnswers([
      {
        kind: 'refuse',
        error: new AtcError('host_unavailable', 'the local host cannot start a terminal yet'),
      },
      { kind: 'succeed' },
    ]),
  });

  const remote = buildStubMemoryProvider({
    kind: 'remote-vm',
    remote: true,
    guest: { directory: '/guest/atc', atc: null },
    prepareHost: () => Promise.withResolvers<void>().promise,
  });

  const ctx = await setupTest({
    targets: [
      {
        id: 'local',
        kind: 'local-pty',
        options: {},
        identity: buildTargetIdentity('local-pty', {}),
        provider: local,
      },
      { id: 'box', kind: 'remote-vm', options: {}, identity: 'remote-vm:test', provider: remote },
    ],
  });

  await ctx.store.writeFleet([
    buildMockFleetEntry({
      sessionID: toSessionID('s-remote'),
      cwd: '/work',
      target: 'box',
      targetIdentity: 'remote-vm:test',
    }),
    buildMockFleetEntry({ sessionID: toSessionID('s-local'), cwd: ctx.directory }),
  ]);

  ignoreRejection(
    restoreFleet({
      manager: ctx.manager,
      store: ctx.store,
      findRuntime: ctx.findRuntime,
      recordTurnEvent: () => {},
      cols: 80,
      rows: 24,
      capMs: 15_000,
      retryDelaysMs: [5000],
      clock,
    }),
    'the test checks the restore while it runs',
  );

  await waitFor(() => {
    expect(clock.collectPending()).toStrictEqual([1000]);
  });

  clock.advance(5000);

  await waitFor(() => {
    expect(local.harnesses.map((harness) => harness.spec.session)).toStrictEqual(['s-local']);
  });

  expect(remote.harnesses).toStrictEqual([]);
});

test.each([
  { saved: 'a turn still under way', kinds: ['working'], state: 'working' },
  { saved: 'a pending prompt', kinds: ['working', 'blocked'], state: 'blocked' },
  { saved: 'a failed turn', kinds: ['working', 'error'], state: 'error' },
  { saved: 'a finished turn', kinds: ['working', 'done'], state: 'done' },
  { saved: 'no turn', kinds: ['started'], state: 'done' },
] as const)(
  'it revives a remote session saved after $saved in state $state when its host kept the agent running',
  async (row) => {
    const remote = buildStubMemoryProvider({
      kind: 'remote-vm',
      remote: true,
      guest: { directory: '/guest/atc', atc: null },
      harnessStart: { created: false },
    });

    const ctx = await setupTest({
      targets: [
        { id: 'box', kind: 'remote-vm', options: {}, identity: 'remote-vm:test', provider: remote },
      ],
    });

    await ctx.store.writeFleet([
      buildMockFleetEntry({
        sessionID: toSessionID('s-busy'),
        cwd: '/work',
        target: 'box',
        targetIdentity: 'remote-vm:test',
        agentSessionID: toAgentSessionID('c-busy'),
      }),
    ]);

    for (const [index, kind] of row.kinds.entries()) {
      await ctx.store.recordEvent(
        { atcId: toSessionID('s-busy'), event: 'Hook', payload: { session_id: 'c-busy' } },
        { kind },
        1_700_000_000_000 + index,
      );
    }

    const restored = await restoreFleet({
      manager: ctx.manager,
      store: ctx.store,
      findRuntime: ctx.findRuntime,
      recordTurnEvent: () => {},
      cols: 80,
      rows: 24,
      capMs: 0,
      retryDelaysMs: [],
    });

    await restored.settled;

    await ctx.manager.sessions[0]?.pty?.waitForStart?.();

    expect(
      ctx.manager.sessions.map((session) => ({
        id: session.id,
        mode: session.mode,
        state: session.state,
      })),
    ).toStrictEqual([{ id: toSessionID('s-busy'), mode: 'pty', state: row.state }]);
  },
);

test('it revives a remote session saved mid-turn as done when its host starts a new agent', async () => {
  const remote = buildStubMemoryProvider({
    kind: 'remote-vm',
    remote: true,
    guest: { directory: '/guest/atc', atc: null },
    harnessStart: { created: true },
  });

  const ctx = await setupTest({
    targets: [
      { id: 'box', kind: 'remote-vm', options: {}, identity: 'remote-vm:test', provider: remote },
    ],
  });

  await ctx.store.writeFleet([
    buildMockFleetEntry({
      sessionID: toSessionID('s-busy'),
      cwd: '/work',
      target: 'box',
      targetIdentity: 'remote-vm:test',
      agentSessionID: toAgentSessionID('c-busy'),
    }),
  ]);

  await ctx.store.recordEvent(
    { atcId: toSessionID('s-busy'), event: 'Hook', payload: { session_id: 'c-busy' } },
    { kind: 'working' },
  );

  const restored = await restoreFleet({
    manager: ctx.manager,
    store: ctx.store,
    findRuntime: ctx.findRuntime,
    recordTurnEvent: () => {},
    cols: 80,
    rows: 24,
    capMs: 0,
    retryDelaysMs: [],
  });

  await restored.settled;

  await ctx.manager.sessions[0]?.pty?.waitForStart?.();

  expect(
    ctx.manager.sessions.map((session) => ({
      id: session.id,
      mode: session.mode,
      state: session.state,
    })),
  ).toStrictEqual([{ id: toSessionID('s-busy'), mode: 'pty', state: 'done' }]);
});

test('it starts the next remote session once the one before it attaches to an agent its host still runs', async () => {
  const remote = buildStubMemoryProvider({
    kind: 'remote-vm',
    remote: true,
    guest: { directory: '/guest/atc', atc: null },
    harnessStart: { created: false },
  });

  const ctx = await setupTest({
    targets: [
      { id: 'box', kind: 'remote-vm', options: {}, identity: 'remote-vm:test', provider: remote },
    ],
  });

  const runtimes = new Map<SessionID, SessionRuntime>([
    [toSessionID('s-remote-1'), createSessionRuntime()],
    [toSessionID('s-remote-2'), createSessionRuntime()],
  ]);

  await ctx.store.writeFleet([
    buildMockFleetEntry({
      sessionID: toSessionID('s-remote-1'),
      cwd: '/work',
      target: 'box',
      targetIdentity: 'remote-vm:test',
    }),
    buildMockFleetEntry({
      sessionID: toSessionID('s-remote-2'),
      cwd: '/work',
      target: 'box',
      targetIdentity: 'remote-vm:test',
    }),
  ]);

  const restored = await restoreFleet({
    manager: ctx.manager,
    store: ctx.store,
    findRuntime: (id) => runtimes.get(id),
    recordTurnEvent: () => {},
    cols: 80,
    rows: 24,
    capMs: 15_000,
    retryDelaysMs: [],
    clock: buildStubClock(Date.now()),
  });

  const outcome = await restored.settled;

  expect(outcome).toBe('finished');

  expect(remote.harnesses.map((harness) => harness.spec.session)).toStrictEqual([
    's-remote-1',
    's-remote-2',
  ]);
});

test('it starts the next remote session once the harness start of the one before it fails', async () => {
  const remote = buildStubMemoryProvider({
    kind: 'remote-vm',
    remote: true,
    guest: { directory: '/guest/atc', atc: null },
    harnessStartRefusal: new Error('host ended the harness'),
  });

  const ctx = await setupTest({
    targets: [
      { id: 'box', kind: 'remote-vm', options: {}, identity: 'remote-vm:test', provider: remote },
    ],
  });

  const runtimes = new Map<SessionID, SessionRuntime>([
    [toSessionID('s-remote-1'), createSessionRuntime()],
    [toSessionID('s-remote-2'), createSessionRuntime()],
  ]);

  await ctx.store.writeFleet([
    buildMockFleetEntry({
      sessionID: toSessionID('s-remote-1'),
      cwd: '/work',
      target: 'box',
      targetIdentity: 'remote-vm:test',
    }),
    buildMockFleetEntry({
      sessionID: toSessionID('s-remote-2'),
      cwd: '/work',
      target: 'box',
      targetIdentity: 'remote-vm:test',
    }),
  ]);

  const restored = await restoreFleet({
    manager: ctx.manager,
    store: ctx.store,
    findRuntime: (id) => runtimes.get(id),
    recordTurnEvent: () => {},
    cols: 80,
    rows: 24,
    capMs: 15_000,
    retryDelaysMs: [],
    clock: buildStubClock(Date.now()),
  });

  const outcome = await restored.settled;

  expect(outcome).toBe('finished');

  expect(remote.harnesses.map((harness) => harness.spec.session)).toStrictEqual([
    's-remote-1',
    's-remote-2',
  ]);
});

test('it counts in the report a start that arrives after its boot cap passed', async () => {
  const ctx = await setupTest();

  ctx.manager.log = ctx.log;

  const clock = buildStubClock(Date.now());
  const first = createSessionRuntime();
  const second = createSessionRuntime();

  const runtimes = new Map<SessionID, SessionRuntime>([
    [toSessionID('s-slow'), first],
    [toSessionID('s-next'), second],
  ]);

  await ctx.store.writeFleet([
    buildMockFleetEntry({ sessionID: toSessionID('s-slow'), cwd: ctx.directory }),
    buildMockFleetEntry({ sessionID: toSessionID('s-next'), cwd: ctx.directory }),
  ]);

  const restored = await restoreFleet({
    manager: ctx.manager,
    store: ctx.store,
    findRuntime: (id) => runtimes.get(id),
    recordTurnEvent: () => {},
    cols: 80,
    rows: 24,
    capMs: 1000,
    retryDelaysMs: [],
    clock,
  });

  await waitFor(() => {
    expect(first.bootWaiter).toBeFunction();
  });

  clock.advance(1000);

  await restored.settled;

  await waitFor(() => {
    expect(second.bootWaiter).toBeFunction();
  });

  clock.advance(500);

  first.startedAt = clock.now();
  first.bootWaiter?.();
  second.startedAt = clock.now();
  second.bootWaiter?.();

  await waitFor(() => {
    expect(ctx.logged).toStrictEqual([
      'atc restored the fleet (registered 2; local: terminals 2, attached 0, started 2, last start 1.5s)',
    ]);
  });
});

test('it reports the start a session had when its boot wait ended, not one from a later restart', async () => {
  const ctx = await setupTest();

  ctx.manager.log = ctx.log;

  const clock = buildStubClock(Date.now());
  const first = createSessionRuntime();
  const second = createSessionRuntime();

  const runtimes = new Map<SessionID, SessionRuntime>([
    [toSessionID('s-first'), first],
    [toSessionID('s-second'), second],
  ]);

  await ctx.store.writeFleet([
    buildMockFleetEntry({ sessionID: toSessionID('s-first'), cwd: ctx.directory }),
    buildMockFleetEntry({ sessionID: toSessionID('s-second'), cwd: ctx.directory }),
  ]);

  const restored = await restoreFleet({
    manager: ctx.manager,
    store: ctx.store,
    findRuntime: (id) => runtimes.get(id),
    recordTurnEvent: () => {},
    cols: 80,
    rows: 24,
    capMs: 15_000,
    retryDelaysMs: [],
    clock,
  });

  await waitFor(() => {
    expect(first.bootWaiter).toBeFunction();
  });

  clock.advance(1000);

  first.startedAt = clock.now();
  first.bootWaiter?.();

  await restored.settled;

  await waitFor(() => {
    expect(second.bootWaiter).toBeFunction();
  });

  clock.advance(1000);

  second.startedAt = clock.now();

  clock.advance(5000);

  first.startedAt = clock.now();
  second.bootWaiter?.();

  await waitFor(() => {
    expect(ctx.logged).toStrictEqual([
      'atc restored the fleet (registered 2; local: terminals 2, attached 0, started 2, last start 2.0s)',
    ]);
  });
});

test('it keeps the start a local session had in the restore when it restarts before the remote lane ends', async () => {
  const clock = buildStubClock(0);
  const local = buildStubMemoryProvider({ kind: 'local-pty' });

  const remote = buildStubMemoryProvider({
    kind: 'remote-vm',
    remote: true,
    guest: { directory: '/guest/atc', atc: null },
    prepareHost: makeQueuedAnswers([{ kind: 'succeed-after', clock, delayMs: 30_000 }]),
  });

  const ctx = await setupTest({
    targets: [
      {
        id: 'local',
        kind: 'local-pty',
        options: {},
        identity: buildTargetIdentity('local-pty', {}),
        provider: local,
      },
      { id: 'box', kind: 'remote-vm', options: {}, identity: 'remote-vm:test', provider: remote },
    ],
  });

  ctx.manager.log = ctx.log;

  const first = createSessionRuntime();
  const second = createSessionRuntime();

  const runtimes = new Map<SessionID, SessionRuntime>([
    [toSessionID('s-local-1'), first],
    [toSessionID('s-local-2'), second],
  ]);

  await ctx.store.writeFleet([
    buildMockFleetEntry({ sessionID: toSessionID('s-local-1'), cwd: ctx.directory }),
    buildMockFleetEntry({ sessionID: toSessionID('s-local-2'), cwd: ctx.directory }),
    buildMockFleetEntry({
      sessionID: toSessionID('s-remote'),
      cwd: '/work',
      target: 'box',
      targetIdentity: 'remote-vm:test',
    }),
  ]);

  ignoreRejection(
    restoreFleet({
      manager: ctx.manager,
      store: ctx.store,
      findRuntime: (id) => runtimes.get(id),
      recordTurnEvent: () => {},
      cols: 80,
      rows: 24,
      capMs: 15_000,
      retryDelaysMs: [],
      clock,
    }),
    'the test checks the restore while it runs',
  );

  await waitFor(() => {
    expect(first.bootWaiter).toBeFunction();
  });

  clock.advance(1000);

  first.startedAt = clock.now();
  first.bootWaiter?.();

  await waitFor(() => {
    expect(local.harnesses).toBeArrayOfSize(2);
  });

  clock.advance(1000);

  second.startedAt = clock.now();
  second.bootWaiter?.();
  clock.advance(18_000);

  first.startedAt = clock.now();
  first.bootWaiter?.();
  clock.advance(10_000);

  await waitFor(() => {
    expect(ctx.logged).toContain(
      'atc restored the fleet (registered 3; local: terminals 2, attached 0, started 2, last start 2.0s; remote: terminals 1, attached 0, started 0, last start none)',
    );
  });
});

test("it keeps the start of a lane's last session when it restarts before the other lane ends", async () => {
  const clock = buildStubClock(0);
  const local = buildStubMemoryProvider({ kind: 'local-pty' });

  const remote = buildStubMemoryProvider({
    kind: 'remote-vm',
    remote: true,
    guest: { directory: '/guest/atc', atc: null },
    prepareHost: makeQueuedAnswers([{ kind: 'succeed-after', clock, delayMs: 30_000 }]),
  });

  const ctx = await setupTest({
    targets: [
      {
        id: 'local',
        kind: 'local-pty',
        options: {},
        identity: buildTargetIdentity('local-pty', {}),
        provider: local,
      },
      { id: 'box', kind: 'remote-vm', options: {}, identity: 'remote-vm:test', provider: remote },
    ],
  });

  ctx.manager.log = ctx.log;

  const runtime = createSessionRuntime();

  await ctx.store.writeFleet([
    buildMockFleetEntry({ sessionID: toSessionID('s-local'), cwd: ctx.directory }),
    buildMockFleetEntry({
      sessionID: toSessionID('s-remote'),
      cwd: '/work',
      target: 'box',
      targetIdentity: 'remote-vm:test',
    }),
  ]);

  ignoreRejection(
    restoreFleet({
      manager: ctx.manager,
      store: ctx.store,
      findRuntime: (id) => (id === toSessionID('s-local') ? runtime : undefined),
      recordTurnEvent: () => {},
      cols: 80,
      rows: 24,
      capMs: 15_000,
      retryDelaysMs: [],
      clock,
    }),
    'the test checks the restore while it runs',
  );

  await waitFor(() => {
    expect(runtime.bootWaiter).toBeFunction();
  });

  clock.advance(1000);

  runtime.startedAt = clock.now();
  runtime.bootWaiter?.();
  clock.advance(19_000);

  runtime.startedAt = clock.now();
  runtime.bootWaiter?.();
  clock.advance(10_000);

  await waitFor(() => {
    expect(ctx.logged).toContain(
      'atc restored the fleet (registered 2; local: terminals 1, attached 0, started 1, last start 1.0s; remote: terminals 1, attached 0, started 0, last start none)',
    );
  });
});

test('it logs the report for a restore that starts no terminal', async () => {
  const ctx = await setupTest();

  ctx.manager.log = ctx.log;

  await ctx.store.writeFleet([
    buildMockFleetEntry({ sessionID: toSessionID('s-gone'), cwd: ctx.directory, exited: true }),
  ]);

  const restored = await restoreFleet({
    manager: ctx.manager,
    store: ctx.store,
    findRuntime: ctx.findRuntime,
    recordTurnEvent: () => {},
    cols: 80,
    rows: 24,
    capMs: 15_000,
    retryDelaysMs: [],
  });

  await restored.settled;

  expect(ctx.logged).toStrictEqual(['atc restored the fleet (registered 1)']);
});

test("it logs each lane's terminals, attaches, and starts, with the time from the restore's start to the lane's last start", async () => {
  const local = buildStubMemoryProvider({ kind: 'local-pty' });

  const remote = buildStubMemoryProvider({
    kind: 'remote-vm',
    remote: true,
    guest: { directory: '/guest/atc', atc: null },
    harnessStart: { created: false },
  });

  const ctx = await setupTest({
    targets: [
      {
        id: 'local',
        kind: 'local-pty',
        options: {},
        identity: buildTargetIdentity('local-pty', {}),
        provider: local,
      },
      { id: 'box', kind: 'remote-vm', options: {}, identity: 'remote-vm:test', provider: remote },
    ],
  });

  ctx.manager.log = ctx.log;

  const clock = buildStubClock(Date.now());
  const localRuntime = createSessionRuntime();

  const runtimes = new Map<SessionID, SessionRuntime>([
    [toSessionID('s-remote'), createSessionRuntime()],
    [toSessionID('s-local'), localRuntime],
  ]);

  await ctx.store.writeFleet([
    buildMockFleetEntry({
      sessionID: toSessionID('s-remote'),
      cwd: '/work',
      target: 'box',
      targetIdentity: 'remote-vm:test',
    }),
    buildMockFleetEntry({ sessionID: toSessionID('s-local'), cwd: ctx.directory }),
  ]);

  const restored = await restoreFleet({
    manager: ctx.manager,
    store: ctx.store,
    findRuntime: (id) => runtimes.get(id),
    recordTurnEvent: () => {},
    cols: 80,
    rows: 24,
    capMs: 15_000,
    retryDelaysMs: [],
    clock,
  });

  await waitFor(() => {
    expect(localRuntime.bootWaiter).toBeFunction();
  });

  clock.advance(4200);

  localRuntime.startedAt = clock.now();
  localRuntime.bootWaiter?.();

  await restored.settled;

  await waitFor(() => {
    expect<readonly unknown[]>(ctx.logged).toStrictEqual([
      expect.stringMatching(/^atc: wake of session s-remote on target 'box' took /u),
      'atc restored the fleet (registered 2; local: terminals 1, attached 0, started 1, last start 4.2s; remote: terminals 1, attached 1, started 0, last start none)',
    ]);
  });
});

test('it settles without waiting for the last session to boot, and logs the report once it boots', async () => {
  const ctx = await setupTest();

  ctx.manager.log = ctx.log;

  const clock = buildStubClock(0);
  const runtime = createSessionRuntime();

  await ctx.store.writeFleet([
    buildMockFleetEntry({ sessionID: toSessionID('s-last'), cwd: ctx.directory }),
  ]);

  const restored = await restoreFleet({
    manager: ctx.manager,
    store: ctx.store,
    findRuntime: (id) => (id === toSessionID('s-last') ? runtime : undefined),
    recordTurnEvent: () => {},
    cols: 80,
    rows: 24,
    capMs: 15_000,
    retryDelaysMs: [],
    clock,
  });

  const outcome = await restored.settled;

  const loggedAtSettle = [...ctx.logged];

  clock.advance(3000);

  runtime.startedAt = clock.now();
  runtime.bootWaiter?.();
  expect(outcome).toBe('finished');
  expect(loggedAtSettle).toStrictEqual([]);

  await waitFor(() => {
    expect(ctx.logged).toStrictEqual([
      'atc restored the fleet (registered 1; local: terminals 1, attached 0, started 1, last start 3.0s)',
    ]);
  });
});

test('it boots a local sub-session of a remote session after its parent, in the remote lane', async () => {
  const spawned: string[] = [];
  const wake = Promise.withResolvers<void>();

  const local = buildStubMemoryProvider({
    kind: 'local-pty',
    onSpawn: (spec) => {
      spawned.push(spec.session);
    },
  });

  const remote = buildStubMemoryProvider({
    kind: 'remote-vm',
    remote: true,
    guest: { directory: '/guest/atc', atc: null },
    prepareHost: () => wake.promise,
    onSpawn: (spec) => {
      spawned.push(spec.session);
    },
  });

  const ctx = await setupTest({
    targets: [
      {
        id: 'local',
        kind: 'local-pty',
        options: {},
        identity: buildTargetIdentity('local-pty', {}),
        provider: local,
      },
      { id: 'box', kind: 'remote-vm', options: {}, identity: 'remote-vm:test', provider: remote },
    ],
  });

  await ctx.store.writeFleet([
    buildMockFleetEntry({
      sessionID: toSessionID('s-remote'),
      cwd: '/work',
      target: 'box',
      targetIdentity: 'remote-vm:test',
    }),
    buildMockFleetEntry({
      sessionID: toSessionID('s-child'),
      cwd: ctx.directory,
      parent: toSessionID('s-remote'),
    }),
    buildMockFleetEntry({ sessionID: toSessionID('s-local'), cwd: ctx.directory }),
  ]);

  const restoring = restoreFleet({
    manager: ctx.manager,
    store: ctx.store,
    findRuntime: ctx.findRuntime,
    recordTurnEvent: () => {},
    cols: 80,
    rows: 24,
    capMs: 15_000,
    retryDelaysMs: [],
  });

  await waitFor(() => {
    expect(spawned).toStrictEqual(['s-local']);
  });

  wake.resolve();

  const restored = await restoring;

  await restored.settled;

  expect(spawned).toStrictEqual(['s-local', 's-remote', 's-child']);
});

test('it lists a session whose host lost its harness as exited with the message of an ended harness, and leaves its fleet row as it is', async () => {
  const reads: (readonly string[])[] = [];

  const box = buildStubMemoryProvider({
    kind: 'box',
    remote: true,
    capabilities: { suspend: true, destroy: true },
    readHarnessFates: (_host, sessions) => {
      reads.push(sessions);

      return Promise.resolve(
        new Map([
          [toSessionID('s-lost'), 'lost'],
          [toSessionID('s-kept'), 'kept'],
        ]),
      );
    },
  });

  const ctx = await setupTest({
    targets: [
      buildMockExecutionTarget({ id: 'box', kind: 'box', identity: 'box:test', provider: box }),
    ],
  });

  const sleeping = {
    cwd: ctx.directory,
    agent: 'claude',
    exited: true,
    suspended: true,
    target: 'box',
    targetIdentity: 'box:test',
    hostKey: toSessionID('s-lost'),
  } as const;

  await ctx.store.writeFleet([
    buildMockFleetEntry({
      ...sleeping,
      sessionID: toSessionID('s-lost'),
      name: 'lost',
      agentSessionID: toAgentSessionID('c-lost'),
    }),
    buildMockFleetEntry({
      ...sleeping,
      sessionID: toSessionID('s-kept'),
      name: 'kept',
      agentSessionID: toAgentSessionID('c-kept'),
      parent: toSessionID('s-lost'),
    }),
  ]);

  const stored = await ctx.store.loadFleet();

  await restoreFleet({
    manager: ctx.manager,
    store: ctx.store,
    findRuntime: ctx.findRuntime,
    recordTurnEvent: () => {},
    cols: 80,
    rows: 24,
    capMs: 0,
  });

  await waitFor(() => {
    expect(
      ctx.manager.sessions.map((session) => [session.id, session.state, session.lastMsg]),
    ).toStrictEqual([
      ['s-lost', 'exited', 'host lost the process'],
      ['s-kept', 'exited', 'asleep'],
    ]);
  });

  const after = await ctx.store.loadFleet();

  expect(reads).toStrictEqual([['s-lost', 's-kept']]);
  expect(after).toStrictEqual(stored);
});

test('it changes nothing for a host whose harness fates cannot be read', async () => {
  const attempts: string[] = [];

  const box = buildStubMemoryProvider({
    kind: 'box',
    remote: true,
    capabilities: { suspend: true, destroy: true },
    readHarnessFates: (host) => {
      attempts.push(host);

      return Promise.reject(new Error('the host is unreachable'));
    },
  });

  const ctx = await setupTest({
    targets: [
      buildMockExecutionTarget({ id: 'box', kind: 'box', identity: 'box:test', provider: box }),
    ],
  });

  await ctx.store.writeFleet([
    buildMockFleetEntry({
      cwd: ctx.directory,
      agent: 'claude',
      exited: true,
      suspended: true,
      target: 'box',
      targetIdentity: 'box:test',
      sessionID: toSessionID('s-asleep'),
      hostKey: toSessionID('s-asleep'),
      name: 'asleep',
      agentSessionID: toAgentSessionID('c-asleep'),
    }),
  ]);

  await restoreFleet({
    manager: ctx.manager,
    store: ctx.store,
    findRuntime: ctx.findRuntime,
    recordTurnEvent: () => {},
    cols: 80,
    rows: 24,
    capMs: 0,
  });

  await waitFor(() => {
    expect(attempts).toStrictEqual(['s-asleep']);
  });

  expect(ctx.manager.sessions.map((session) => session.lastMsg)).toStrictEqual(['asleep']);
});

test('it restores the rest of the fleet past a row whose repository cannot be resolved', async () => {
  const ctx = await setupTest();

  const locked = createTempDir('atc-restore-locked-').path;

  mkdirSync(join(locked, 'work'));
  chmodSync(locked, 0o000);

  registerTestCleanup(() => {
    chmodSync(locked, 0o700);
  });

  await ctx.store.writeFleet([
    buildMockFleetEntry({ sessionID: toSessionID('s-local'), cwd: ctx.directory }),
    buildMockFleetEntry({
      sessionID: toSessionID('s-cloud'),
      cwd: join(ctx.directory, 'cloud-main'),
      target: 'cloud',
      exited: true,
    }),
    buildMockFleetEntry({ sessionID: toSessionID('s-locked'), cwd: join(locked, 'work') }),
    buildMockFleetEntry({ sessionID: toSessionID('s-killed'), cwd: ctx.directory, exited: true }),
    buildMockFleetEntry({ sessionID: toSessionID('s-after'), cwd: ctx.directory }),
  ]);

  const restored = await restoreFleet({
    manager: ctx.manager,
    store: ctx.store,
    findRuntime: ctx.findRuntime,
    recordTurnEvent: () => {},
    cols: 80,
    rows: 24,
    capMs: 0,
  });

  await restored.settled;

  expect(
    ctx.manager.sessions.map((session) => [session.id, session.mode, session.pty !== null]),
  ).toIncludeAllMembers([
    ['s-local', 'pty', true],
    ['s-cloud', 'headless', false],
    ['s-killed', 'headless', false],
    ['s-after', 'pty', true],
  ]);

  expect(ctx.manager.sessions.map((session) => session.id)).toContain(toSessionID('s-locked'));
});

test('it forgets an exited session restored on a target the daemon cannot use', async () => {
  const ctx = await setupTest();

  await ctx.store.writeFleet([
    buildMockFleetEntry({
      sessionID: toSessionID('s-cloud'),
      cwd: join(ctx.directory, 'cloud-main'),
      target: 'cloud',
      exited: true,
    }),
  ]);

  const restored = await restoreFleet({
    manager: ctx.manager,
    store: ctx.store,
    findRuntime: ctx.findRuntime,
    recordTurnEvent: () => {},
    cols: 80,
    rows: 24,
    capMs: 0,
  });

  await ctx.manager.forget(toSessionID('s-cloud'));

  expect(restored.restored).toBe(1);
  expect(ctx.manager.sessions).toStrictEqual([]);
});

test('it lists a restored exited worktree session under the worktree itself', async () => {
  const ctx = await setupTest();

  const worktree = join(ctx.directory, 'wt');

  mkdirSync(worktree);
  writeFileSync(join(worktree, '.git'), `gitdir: ${ctx.directory}/main/.git/worktrees/wt\n`);

  await ctx.store.writeFleet([
    buildMockFleetEntry({ sessionID: toSessionID('s-wt'), cwd: worktree, exited: true }),
  ]);

  await restoreFleet({
    manager: ctx.manager,
    store: ctx.store,
    findRuntime: ctx.findRuntime,
    recordTurnEvent: () => {},
    cols: 80,
    rows: 24,
    capMs: 0,
  });

  expect(ctx.manager.sessions.map((session) => [session.id, session.repoRoot])).toStrictEqual([
    ['s-wt', worktree],
  ]);
});

test('it regroups a revived exited worktree session under its repository', async () => {
  const ctx = await setupTest();

  const worktree = join(ctx.directory, 'wt');

  mkdirSync(worktree);
  writeFileSync(join(worktree, '.git'), `gitdir: ${ctx.directory}/main/.git/worktrees/wt\n`);

  await ctx.store.writeFleet([
    buildMockFleetEntry({ sessionID: toSessionID('s-wt'), cwd: worktree, exited: true }),
  ]);

  await restoreFleet({
    manager: ctx.manager,
    store: ctx.store,
    findRuntime: ctx.findRuntime,
    recordTurnEvent: () => {},
    cols: 80,
    rows: 24,
    capMs: 0,
  });

  await ctx.manager.adoptTerminal(toSessionID('s-wt'), 80, 24, () => true);

  expect(
    ctx.manager.sessions.map((session) => [session.id, session.pty !== null, session.repoRoot]),
  ).toStrictEqual([['s-wt', true, join(ctx.directory, 'main')]]);
});

test('it lists one local session after a local spawn resumes the agent session of a stored row without a target identity', async () => {
  const ctx = await setupTest();

  await ctx.store.writeFleet([
    buildMockFleetEntry({
      sessionID: toSessionID('s-legacy'),
      agentSessionID: toAgentSessionID('a-shared'),
      cwd: ctx.directory,
    }),
  ]);

  await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'resumed',
    prompt: '',
    cols: 80,
    rows: 24,
    resume: toAgentSessionID('a-shared'),
    target: 'local',
  });

  const restarted = createSessionManager({
    legacyBrokerPlaceholders: [],
    fallback: buildMockAgentAdapter(),
    store: ctx.store,
    statusPath: ctx.statusPath,
    adapters: [],
    targets: ctx.targets,
  });

  registerTestCleanup(() => {
    restarted.detachAll();
  });

  const restored = await restoreFleet({
    manager: restarted,
    store: ctx.store,
    findRuntime: ctx.findRuntime,
    recordTurnEvent: () => {},
    cols: 80,
    rows: 24,
    capMs: 0,
  });

  await restored.settled;

  expect(restarted.sessions.map((session) => session.pty !== null)).toStrictEqual([true]);
});

test('it keeps every stored fleet row restorable when a spawn writes the fleet before the restore', async () => {
  const ctx = await setupTest();

  await ctx.store.writeFleet([
    buildMockFleetEntry({ sessionID: toSessionID('s-live-a'), name: 'live-a', cwd: ctx.directory }),
    buildMockFleetEntry({ sessionID: toSessionID('s-live-b'), name: 'live-b', cwd: ctx.directory }),
    buildMockFleetEntry({
      sessionID: toSessionID('s-exited-a'),
      name: 'exited-a',
      cwd: ctx.directory,
      exited: true,
    }),
    buildMockFleetEntry({
      sessionID: toSessionID('s-exited-b'),
      name: 'exited-b',
      cwd: ctx.directory,
      exited: true,
    }),
  ]);

  await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'fresh',
    prompt: '',
    cols: 80,
    rows: 24,
  });

  const restored = await restoreFleet({
    manager: ctx.manager,
    store: ctx.store,
    findRuntime: ctx.findRuntime,
    recordTurnEvent: () => {},
    cols: 80,
    rows: 24,
    capMs: 0,
  });

  await restored.settled;

  expect(restored.restored).toBe(4);

  expect(
    ctx.manager.sessions.map((session) => [session.name, session.pty !== null]),
  ).toIncludeSameMembers([
    ['live-a', true],
    ['live-b', true],
    ['exited-a', false],
    ['exited-b', false],
    ['fresh', true],
  ]);
});

test('it keeps every stored fleet row when a rename and a deliberate kill write the fleet before the restore', async () => {
  const ctx = await setupTest();

  await ctx.store.writeFleet([
    buildMockFleetEntry({ sessionID: toSessionID('s-live-a'), name: 'live-a', cwd: ctx.directory }),
    buildMockFleetEntry({
      sessionID: toSessionID('s-exited-a'),
      name: 'exited-a',
      cwd: ctx.directory,
      exited: true,
    }),
  ]);

  const fresh = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'fresh',
    prompt: '',
    cols: 80,
    rows: 24,
  });

  ctx.manager.updateSession(fresh.id, { name: 'renamed' });

  await ctx.manager.kill(fresh.id);

  await waitFor(() => {
    expect(fresh.state).toBe('exited');
  });

  await ctx.manager.kill(fresh.id);

  const restored = await restoreFleet({
    manager: ctx.manager,
    store: ctx.store,
    findRuntime: ctx.findRuntime,
    recordTurnEvent: () => {},
    cols: 80,
    rows: 24,
    capMs: 0,
  });

  await restored.settled;

  expect(restored.restored).toBe(2);

  expect(
    ctx.manager.sessions.map((session) => [session.name, session.pty !== null]),
  ).toIncludeSameMembers([
    ['live-a', true],
    ['exited-a', false],
  ]);
});

test('it queues no message for the sessions it restores', async () => {
  const ctx = await setupTest({ takesMessages: true });

  await ctx.store.writeFleet([
    buildMockFleetEntry({
      sessionID: toSessionID('s-a'),
      agentSessionID: toAgentSessionID('a-a'),
      cwd: ctx.directory,
    }),
    buildMockFleetEntry({ sessionID: toSessionID('s-b'), cwd: ctx.directory }),
  ]);

  await ctx.store.recordEvent(
    { atcId: toSessionID('s-a'), event: 'UserPromptSubmit', payload: { session_id: 'a-a' } },
    { kind: 'working' },
  );

  await restoreFleet({
    manager: ctx.manager,
    store: ctx.store,
    findRuntime: ctx.findRuntime,
    recordTurnEvent: () => {},
    cols: 80,
    rows: 24,
    capMs: 0,
  });

  const pendingA = await ctx.store.readPendingMessages({ atcID: toSessionID('s-a') });
  const pendingB = await ctx.store.readPendingMessages({ atcID: toSessionID('s-b') });

  expect([pendingA, pendingB]).toStrictEqual([[], []]);
});

test('it leaves stopped a session a caller stops while it waits behind an earlier one', async () => {
  const ctx = await setupTest();

  await ctx.store.writeFleet([
    buildMockFleetEntry({ sessionID: toSessionID('s-first'), cwd: ctx.directory }),
    buildMockFleetEntry({ sessionID: toSessionID('s-second'), cwd: ctx.directory }),
  ]);

  const firstRuntime = createSessionRuntime();

  const restored = await restoreFleet({
    manager: ctx.manager,
    store: ctx.store,
    findRuntime: (id) => (id === toSessionID('s-first') ? firstRuntime : undefined),
    recordTurnEvent: () => {},
    cols: 80,
    rows: 24,
    capMs: 0,
    retryDelaysMs: [],
  });

  await waitFor(() => {
    expect(firstRuntime.bootWaiter).not.toBeNull();
  });

  const outcome = await ctx.manager.kill(toSessionID('s-second'), true);

  firstRuntime.bootWaiter?.();

  await restored.settled;

  expect(outcome).toBe('stopped');

  expect(ctx.manager.sessions).toMatchObject([
    { id: 's-first', mode: 'pty' },
    { id: 's-second', state: 'exited', lastMsg: 'killed', desired: 'stop', pty: null },
  ]);
});

test('it leaves down a session a later restore started that then crashes', async () => {
  const ctx = await setupTest();

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
    resume: toAgentSessionID('c-1'),
  });

  await ctx.manager.writeFleet();

  session.pty?.killForced?.();

  await waitFor(() => {
    expect(session.state).toBe('exited');
  });

  await restoreFleet({
    manager: ctx.manager,
    store: ctx.store,
    findRuntime: ctx.findRuntime,
    recordTurnEvent: () => {},
    cols: 80,
    rows: 24,
    capMs: 0,
  });

  session.pty?.killForced?.();

  await waitFor(async () => {
    const fleet = await ctx.store.loadFleet();

    expect(fleet).toMatchObject([{ sessionID: session.id, exited: true, crashed: true }]);
  });
});
