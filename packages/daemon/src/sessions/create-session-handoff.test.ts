import { Database } from 'bun:sqlite';
import { expect, mock, spyOn, test } from 'bun:test';
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { buildStubClock } from '@atc/core/test-utils/build-stub-clock';
import type { AgentAdapter, ExecutionProvider } from '@atc/plugin-api';
import { buildMockAgentProfile } from '@atc/plugin-api/test-utils/build-mock-agent-profile';
import { buildMockTurnUsage } from '@atc/plugin-api/test-utils/build-mock-turn-usage';
import type { AdapterEvent } from '@atc/protocol';
import type { TurnRecord } from '@atc/store';
import { openTestStateStore } from '@atc/store/test-utils/open-test-state-store';
import { seedLaterEpochSessionOwner } from '@atc/store/test-utils/seed-later-epoch-session-owner';
import { seedReadyMaterialization } from '@atc/store/test-utils/seed-ready-materialization';
import { toAgentSessionID, toSessionID } from '@atcx/contract';
import type { SessionID, TurnEnd } from '@atcx/contract';
import { AtcError } from '@atcx/contract/light';
import { registerTestCleanup, waitFor } from '@zgeoff/testing';
import { createTempDir } from '@zgeoff/testing/fs';
import invariant from 'tiny-invariant';
import { buildTargetAccessFromGrants } from '../auth/build-target-access-from-grants';
import { buildMockExecutionTarget } from '../test-utils/build-mock-execution-target';
import { buildStubHarnessAdapter } from '../test-utils/build-stub-harness-adapter';
import { buildStubHeadlessTurns } from '../test-utils/build-stub-headless-turns';
import { buildStubMemoryProvider } from '../test-utils/build-stub-memory-provider';
import { createSessionHandoff } from './create-session-handoff';
import { createSessionInput } from './create-session-input';
import { createSessionManager } from './create-session-manager';
import { createSessionRuntime } from './create-session-runtime';
import type { SessionRuntime } from './create-session-runtime';
import { createSessionTurns } from './create-session-turns';
import { MENU_TIMING } from './menu-terminal';
import { startHeadlessTurn as runHeadlessTurn } from './start-headless-turn';

interface SetupTestConfig {
  readonly adapter: AgentAdapter;
  readonly startProcess?: ExecutionProvider['startProcess'];
}

async function setupTest(config: SetupTestConfig) {
  const temporaryDirectory = createTempDir('atc-session-handoff-');
  const dbPath = join(temporaryDirectory.path, 'state.db');

  const store = await openTestStateStore(dbPath);

  registerTestCleanup(() => store.stop());

  const clock = buildStubClock(1_000_000);

  const runtimes = new Map<SessionID, SessionRuntime>();

  const provider = buildStubMemoryProvider({
    kind: 'local-pty',
    ...(config.startProcess === undefined ? {} : { startProcess: config.startProcess }),
  });

  const manager = createSessionManager({
    legacyBrokerPlaceholders: [],
    fallback: null,
    store,
    statusPath: join(temporaryDirectory.path, 'status.json'),
    adapters: [config.adapter],
    targets: [buildMockExecutionTarget({ id: 'local', identity: 'local-pty:test', provider })],
    events: {
      onEvent: (kind, session) => {
        if (kind === 'added') {
          runtimes.set(session.id, createSessionRuntime());
        }
      },
    },
  });

  registerTestCleanup(() => {
    manager.detachAll();
  });

  const startQueuedTurn = mock<
    (sessionID: SessionID, number: number, prompt: string, onEnded: () => void) => boolean
  >(() => true);

  const recordTurn = mock<
    (sessionID: SessionID, ev: Readonly<AdapterEvent> | null, turn: TurnRecord) => Promise<void>
  >(() => Promise.resolve());

  const turns = createSessionTurns({
    manager,
    store,
    findRuntime: (id) => runtimes.get(id),
    startTurn: startQueuedTurn,
    recordTurn,
  });

  const scheduleResize = mock<(sessionID: SessionID) => void>();

  const handoff = createSessionHandoff({
    manager,
    findRuntime: (id) => runtimes.get(id),
    ejectSettleMs: 4000,
    scheduleEjectSettle: clock.schedule,
    turns,
    scheduleResize,
  });

  const input = createSessionInput({
    manager,
    clock,
    findRuntime: (id) => runtimes.get(id),
    menuTiming: MENU_TIMING,
    turns,
  });

  return {
    directory: temporaryDirectory.path,
    dbPath,
    store,
    clock,
    provider,
    manager,
    runtimes,
    turns,
    input,
    startQueuedTurn,
    recordTurn,
    scheduleResize,
    handoff,
    startTurn: (sessionID: SessionID, prompt: string) =>
      runHeadlessTurn({
        manager,
        findRuntime: (id) => runtimes.get(id),
        sessionID,
        number: 1,
        prompt,
        recordTurnEvent: () => {},
        reporterSocket: join(temporaryDirectory.path, 'reporter.sock'),
        stateDir: temporaryDirectory.path,
        onEnded: () => {},
      }),
  };
}

test("it ends the terminal's running turn as stopped when the session is ejected", async () => {
  const ctx = await setupTest({
    adapter: { ...buildStubHarnessAdapter(), headless: buildStubHeadlessTurns().headless },
  });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
    resume: toAgentSessionID('a-1'),
  });

  ctx.turns.applyTerminalEvent(session.id, { kind: 'working', message: 'look around' });

  await ctx.handoff.yankSession(session.id, 'finish the review', () => true);

  expect(ctx.recordTurn.mock.calls).toStrictEqual([
    [session.id, null, { kind: 'started', number: 1, prompt: 'look around' }],
    [
      session.id,
      null,
      {
        kind: 'ended',
        number: 1,
        end: { kind: 'failed', reason: 'stopped', detail: 'the turn was stopped', usage: null },
      },
    ],
  ]);
});

test('it ends a line submitted to the terminal that its agent never reported, so the handoff turn runs first', async () => {
  const ctx = await setupTest({
    adapter: { ...buildStubHarnessAdapter(), headless: buildStubHeadlessTurns().headless },
  });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
    resume: toAgentSessionID('a-1'),
  });

  await ctx.turns.addTurn(session.id, 'an unreported line', null);
  await ctx.handoff.yankSession(session.id, 'finish the review', () => true);

  ctx.clock.advance(4000);

  expect({
    recorded: ctx.recordTurn.mock.calls,
    started: ctx.startQueuedTurn.mock.calls.map(([, number, prompt]) => [number, prompt]),
  }).toStrictEqual({
    recorded: [
      [
        session.id,
        null,
        {
          kind: 'ended',
          number: 1,
          end: { kind: 'failed', reason: 'stopped', detail: 'the turn was stopped', usage: null },
        },
      ],
    ],
    started: [[2, 'finish the review']],
  });
});

test("it answers an eject with its handoff prompt's turn", async () => {
  const ctx = await setupTest({
    adapter: { ...buildStubHarnessAdapter(), headless: buildStubHeadlessTurns().headless },
  });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
    resume: toAgentSessionID('a-1'),
  });

  const ejected = await ctx.handoff.yankSession(session.id, 'finish the review', () => true);

  expect(ejected).toStrictEqual({ turn: 1 });
});

test('it starts no turn while an eject waits, and then starts the handoff turn before a later submit', async () => {
  const ctx = await setupTest({
    adapter: { ...buildStubHarnessAdapter(), headless: buildStubHeadlessTurns().headless },
  });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
    resume: toAgentSessionID('a-1'),
  });

  await ctx.handoff.yankSession(session.id, 'finish the review', () => true);
  await ctx.turns.addTurn(session.id, 'then run the tests', null);

  const heldStarts = ctx.startQueuedTurn.mock.calls.length;

  ctx.clock.advance(4000);

  expect({
    heldStarts,
    started: ctx.startQueuedTurn.mock.calls.map(([, number, prompt]) => [number, prompt]),
  }).toStrictEqual({
    heldStarts: 0,
    started: [
      [1, 'finish the review'],
      [2, 'then run the tests'],
    ],
  });
});

test('it queues a line submitted while an eject stores its handoff turn behind that turn, and never writes it to the terminal', async () => {
  const ctx = await setupTest({
    adapter: { ...buildStubHarnessAdapter(), headless: buildStubHeadlessTurns().headless },
  });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
    resume: toAgentSessionID('a-1'),
  });

  const addTurn = ctx.store.addTurn;
  const stored = Promise.withResolvers<void>();

  spyOn(ctx.store, 'addTurn').mockImplementationOnce(async (...args) => {
    await stored.promise;
    await addTurn(...args);
  });

  const ejected = ctx.handoff.yankSession(session.id, 'finish the review', () => true);
  const submitted = ctx.input.writeSessionLine(session.id, 'then run the tests', null, () => true);

  stored.resolve();

  await Promise.all([ejected, submitted]);

  ctx.clock.advance(4000);

  expect({
    written: ctx.provider.harnesses[0]?.written,
    started: ctx.startQueuedTurn.mock.calls.map(([, number, prompt]) => [number, prompt]),
  }).toStrictEqual({
    written: [],
    started: [
      [1, 'finish the review'],
      [2, 'then run the tests'],
    ],
  });
});

test('it holds a line submitted during a first eject that fails while a second eject stores its handoff turn', async () => {
  const ctx = await setupTest({
    adapter: { ...buildStubHarnessAdapter(), headless: buildStubHeadlessTurns().headless },
  });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
    resume: toAgentSessionID('a-1'),
  });

  const addTurn = ctx.store.addTurn;
  const failed = Promise.withResolvers<void>();
  const stored = Promise.withResolvers<void>();

  spyOn(ctx.store, 'addTurn')
    .mockImplementationOnce(async () => {
      await failed.promise;

      throw new Error('the disk is full');
    })
    .mockImplementationOnce(async (...args) => {
      await stored.promise;
      await addTurn(...args);
    });

  const first = ctx.handoff.yankSession(session.id, 'finish the review', () => true);
  const submitted = ctx.input.writeSessionLine(session.id, 'then run the tests', null, () => true);
  const second = ctx.handoff.yankSession(session.id, 'finish the review', () => true);

  failed.resolve();

  await expect(first).rejects.toThrow('the disk is full');

  const queuedWhileHeld = ctx.runtimes.get(session.id)?.queuedTurns.map((turn) => turn.number);

  stored.resolve();

  await Promise.all([second, submitted]);

  ctx.clock.advance(4000);

  expect({
    queuedWhileHeld,
    written: ctx.provider.harnesses[0]?.written,
    started: ctx.startQueuedTurn.mock.calls.map(([, number, prompt]) => [number, prompt]),
  }).toStrictEqual({
    queuedWhileHeld: [2],
    written: [],
    started: [
      [2, 'finish the review'],
      [3, 'then run the tests'],
    ],
  });
});

test('it holds a turn submitted while an adopt starts its terminal, and ends it once the terminal runs', async () => {
  const ctx = await setupTest({
    adapter: { ...buildStubHarnessAdapter(), headless: buildStubHeadlessTurns().headless },
  });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
    resume: toAgentSessionID('a-1'),
  });

  await ctx.handoff.yankSession(session.id, 'finish the review', () => true);

  const adoptTerminal = ctx.manager.adoptTerminal;

  spyOn(ctx.manager, 'adoptTerminal').mockImplementationOnce(async (...args) => {
    await ctx.turns.addTurn(session.id, 'then run the tests', null);

    ctx.clock.advance(4000);
    ctx.runtimes.get(session.id)?.pendingEject?.settle();

    return adoptTerminal(...args);
  });

  await ctx.handoff.adoptSession(session.id, 80, 24, null);

  expect({
    ended: ctx.recordTurn.mock.calls.map((call) => call[2].number),
    started: ctx.startQueuedTurn.mock.calls,
  }).toStrictEqual({ ended: [1, 2], started: [] });
});

test("it keeps an eject's queue through an adopt whose terminal fails to start, and runs it once the wait settles again", async () => {
  const ctx = await setupTest({
    adapter: { ...buildStubHarnessAdapter(), headless: buildStubHeadlessTurns().headless },
  });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
    resume: toAgentSessionID('a-1'),
  });

  await ctx.handoff.yankSession(session.id, 'finish the review', () => true);

  spyOn(ctx.manager, 'adoptTerminal').mockImplementationOnce(async () => {
    await ctx.turns.addTurn(session.id, 'then run the tests', null);

    ctx.clock.advance(4000);

    return null;
  });

  const adopted = await ctx.handoff.adoptSession(session.id, 80, 24, null);

  const startsAfterAdopt = ctx.startQueuedTurn.mock.calls.length;

  ctx.clock.advance(4000);

  expect({
    adopted,
    startsAfterAdopt,
    started: ctx.startQueuedTurn.mock.calls.map(([, number, prompt]) => [number, prompt]),
  }).toStrictEqual({
    adopted: 'missing',
    startsAfterAdopt: 0,
    started: [
      [1, 'finish the review'],
      [2, 'then run the tests'],
    ],
  });
});

test("it keeps an eject's queue held while one adopt launches and another adopt is refused", async () => {
  const ctx = await setupTest({
    adapter: { ...buildStubHarnessAdapter(), headless: buildStubHeadlessTurns().headless },
  });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
    resume: toAgentSessionID('a-1'),
  });

  await ctx.handoff.yankSession(session.id, 'finish the review', () => true);

  const adoptTerminal = ctx.manager.adoptTerminal;
  const launched = Promise.withResolvers<void>();

  spyOn(ctx.manager, 'adoptTerminal')
    .mockImplementationOnce(async (...args) => {
      await launched.promise;

      return adoptTerminal(...args);
    })
    .mockImplementationOnce(() => Promise.resolve(null));

  const first = ctx.handoff.adoptSession(session.id, 80, 24, null);

  const second = await ctx.handoff.adoptSession(session.id, 80, 24, null);

  const timersDuringLaunch = ctx.clock.collectPending();

  ctx.clock.advance(4000);
  ctx.runtimes.get(session.id)?.pendingEject?.settle();
  const startsDuringLaunch = ctx.startQueuedTurn.mock.calls.length;

  launched.resolve();

  expect({
    second,
    first: await first,
    timersDuringLaunch,
    startsDuringLaunch,
    ended: ctx.recordTurn.mock.calls.map((call) => call[2].number),
    started: ctx.startQueuedTurn.mock.calls,
  }).toStrictEqual({
    second: 'missing',
    first: 'ok',
    timersDuringLaunch: [],
    startsDuringLaunch: 0,
    ended: [1],
    started: [],
  });
});

test('it refuses an eject whose terminal another replaces while the handoff turn is stored, and keeps the new terminal', async () => {
  const ctx = await setupTest({
    adapter: { ...buildStubHarnessAdapter(), headless: buildStubHeadlessTurns().headless },
  });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
    resume: toAgentSessionID('a-1'),
  });

  const addTurn = ctx.store.addTurn;

  spyOn(ctx.store, 'addTurn').mockImplementationOnce(async (...args) => {
    ctx.provider.harnesses[0]?.emitExit({ exitCode: 0 });

    await waitFor(() => {
      expect(session.pty).toBeNull();
    });

    await ctx.handoff.adoptSession(session.id, 80, 24, null);

    await addTurn(...args);
  });

  const ejected = await ctx.handoff.yankSession(session.id, 'finish the review', () => true);

  expect({
    ejected,
    mode: session.mode,
    exit: ctx.provider.harnesses[1]?.readExit(),
  }).toStrictEqual({ ejected: 'missing', mode: 'pty', exit: null });
});

test('it ends the handoff turn and every queued turn as stopped when the session stops during the wait', async () => {
  const ctx = await setupTest({
    adapter: { ...buildStubHarnessAdapter(), headless: buildStubHeadlessTurns().headless },
  });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
    resume: toAgentSessionID('a-1'),
  });

  await ctx.handoff.yankSession(session.id, 'finish the review', () => true);
  await ctx.turns.addTurn(session.id, 'then run the tests', null);

  ctx.runtimes.get(session.id)?.pendingEject?.stop();
  ctx.clock.advance(4000);

  const stopped: TurnEnd = {
    kind: 'failed',
    reason: 'stopped',
    detail: 'the turn was stopped',
    usage: null,
  };

  expect({
    recorded: ctx.recordTurn.mock.calls,
    started: ctx.startQueuedTurn.mock.calls,
  }).toStrictEqual({
    recorded: [
      [session.id, null, { kind: 'ended', number: 1, end: stopped }],
      [session.id, null, { kind: 'ended', number: 2, end: stopped }],
    ],
    started: [],
  });
});

test('it starts a turn submitted after a stop during the wait only once the eject settles', async () => {
  const ctx = await setupTest({
    adapter: { ...buildStubHarnessAdapter(), headless: buildStubHeadlessTurns().headless },
  });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
    resume: toAgentSessionID('a-1'),
  });

  await ctx.handoff.yankSession(session.id, 'finish the review', () => true);

  ctx.runtimes.get(session.id)?.pendingEject?.stop();

  await ctx.turns.addTurn(session.id, 'then run the tests', null);

  const heldStarts = ctx.startQueuedTurn.mock.calls.length;

  ctx.clock.advance(4000);

  expect({
    heldStarts,
    started: ctx.startQueuedTurn.mock.calls.map(([, number, prompt]) => [number, prompt]),
  }).toStrictEqual({ heldStarts: 0, started: [[2, 'then run the tests']] });
});

test("it ends an eject's queued turns as stopped when the session is adopted during the wait, and starts none of them", async () => {
  const ctx = await setupTest({
    adapter: { ...buildStubHarnessAdapter(), headless: buildStubHeadlessTurns().headless },
  });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
    resume: toAgentSessionID('a-1'),
  });

  await ctx.handoff.yankSession(session.id, 'finish the review', () => true);
  await ctx.turns.addTurn(session.id, 'then run the tests', null);
  await ctx.handoff.adoptSession(session.id, 80, 24, null);
  await ctx.turns.addTurn(session.id, 'and fix what fails', null);

  ctx.clock.advance(4000);

  const stopped: TurnEnd = {
    kind: 'failed',
    reason: 'stopped',
    detail: 'the turn was stopped',
    usage: null,
  };

  expect({
    recorded: ctx.recordTurn.mock.calls,
    started: ctx.startQueuedTurn.mock.calls,
  }).toStrictEqual({
    recorded: [
      [session.id, null, { kind: 'ended', number: 1, end: stopped }],
      [session.id, null, { kind: 'ended', number: 2, end: stopped }],
    ],
    started: [],
  });
});

test("it ends an eject's handoff turn only once an adopt's terminal runs", async () => {
  const ctx = await setupTest({
    adapter: { ...buildStubHarnessAdapter(), headless: buildStubHeadlessTurns().headless },
  });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
    resume: toAgentSessionID('a-1'),
  });

  await ctx.handoff.yankSession(session.id, 'finish the review', () => true);

  const adoptTerminal = ctx.manager.adoptTerminal;
  const endedAtLaunch: number[] = [];

  spyOn(ctx.manager, 'adoptTerminal').mockImplementationOnce((...args) => {
    endedAtLaunch.push(...ctx.recordTurn.mock.calls.map((call) => call[2].number));

    return adoptTerminal(...args);
  });

  await ctx.handoff.adoptSession(session.id, 80, 24, null);

  expect({
    endedAtLaunch,
    ended: ctx.recordTurn.mock.calls.map((call) => call[2].number),
  }).toStrictEqual({ endedAtLaunch: [], ended: [1] });
});

test("it keeps an eject's queue when an adopt outside the access is refused", async () => {
  const ctx = await setupTest({
    adapter: { ...buildStubHarnessAdapter(), headless: buildStubHeadlessTurns().headless },
  });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
    resume: toAgentSessionID('a-1'),
  });

  await ctx.handoff.yankSession(session.id, 'finish the review', () => true);

  const adopted = await ctx.handoff.adoptSession(
    session.id,
    80,
    24,
    buildTargetAccessFromGrants([{ target: 'remote-vm', targetIdentity: 'remote-vm:elsewhere' }]),
  );

  ctx.clock.advance(4000);

  expect({
    adopted,
    recorded: ctx.recordTurn.mock.calls,
    started: ctx.startQueuedTurn.mock.calls.map(([, number, prompt]) => [number, prompt]),
  }).toStrictEqual({ adopted: 'missing', recorded: [], started: [[1, 'finish the review']] });
});

test('it keeps the wait of an eject that starts while an adopt launches its terminal', async () => {
  const ctx = await setupTest({
    adapter: { ...buildStubHarnessAdapter(), headless: buildStubHeadlessTurns().headless },
  });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
    resume: toAgentSessionID('a-1'),
  });

  await ctx.handoff.yankSession(session.id, 'finish the review', () => true);

  const adoptTerminal = ctx.manager.adoptTerminal;
  const ejected = Promise.withResolvers<unknown>();

  spyOn(ctx.manager, 'adoptTerminal').mockImplementationOnce(async (...args) => {
    const adopted = await adoptTerminal(...args);
    const second = await ctx.handoff.yankSession(session.id, 'then run the tests', () => true);

    ejected.resolve(second);

    return adopted;
  });

  await ctx.handoff.adoptSession(session.id, 80, 24, null);

  const second = await ejected.promise;

  const isHeld = ctx.runtimes.get(session.id)?.pendingEject !== null;

  ctx.clock.advance(4000);

  expect({
    second,
    isHeld,
    started: ctx.startQueuedTurn.mock.calls.map(([, number, prompt]) => [number, prompt]),
  }).toStrictEqual({ second: { turn: 2 }, isHeld: true, started: [[2, 'then run the tests']] });
});

test('it refuses an eject whose session leaves the access while the handoff turn is stored, and keeps the terminal', async () => {
  const ctx = await setupTest({
    adapter: { ...buildStubHarnessAdapter(), headless: buildStubHeadlessTurns().headless },
  });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
    resume: toAgentSessionID('a-1'),
  });

  let isInReach = true;
  const addTurn = ctx.store.addTurn;

  spyOn(ctx.store, 'addTurn').mockImplementationOnce(async (...args) => {
    isInReach = false;

    await addTurn(...args);
  });

  const ejected = await ctx.handoff.yankSession(session.id, 'finish the review', () => isInReach);

  expect({
    ejected,
    mode: session.mode,
    exit: ctx.provider.harnesses[0]?.readExit(),
    recorded: ctx.recordTurn.mock.calls,
  }).toStrictEqual({
    ejected: 'missing',
    mode: 'pty',
    exit: null,
    recorded: [
      [
        session.id,
        null,
        {
          kind: 'ended',
          number: 1,
          end: {
            kind: 'failed',
            reason: 'stopped',
            detail: 'the session left its terminal before the eject',
            usage: null,
          },
        },
      ],
    ],
  });
});

test('it refuses a line whose session leaves the access while an eject holds it', async () => {
  const ctx = await setupTest({
    adapter: { ...buildStubHarnessAdapter(), headless: buildStubHeadlessTurns().headless },
  });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
    resume: toAgentSessionID('a-1'),
  });

  let isInReach = true;
  const ejected = ctx.handoff.yankSession(session.id, 'finish the review', () => true);

  const submitted = ctx.input.writeSessionLine(
    session.id,
    'then run the tests',
    null,
    () => isInReach,
  );

  isInReach = false;

  await ejected;

  ctx.clock.advance(4000);

  expect({
    submitted: await submitted,
    started: ctx.startQueuedTurn.mock.calls.map(([, number, prompt]) => [number, prompt]),
  }).toStrictEqual({ submitted: 'missing', started: [[1, 'finish the review']] });
});

test("it refuses an eject whose handoff turn SQLite rejects with the store's error, and keeps the session's terminal", async () => {
  const ctx = await setupTest({
    adapter: { ...buildStubHarnessAdapter(), headless: buildStubHeadlessTurns().headless },
  });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
    resume: toAgentSessionID('a-1'),
  });

  const db = new Database(ctx.dbPath);

  db.run(
    "CREATE TRIGGER refuse BEFORE INSERT ON turns BEGIN SELECT RAISE(ABORT, 'database or disk is full'); END",
  );

  db.close();

  const ejected = ctx.handoff.yankSession(session.id, 'finish the review', () => true);

  await expect(ejected).rejects.toThrow('database or disk is full');

  expect({
    mode: session.mode,
    alive: session.pty !== null,
    exit: ctx.provider.harnesses[0]?.readExit(),
    timers: ctx.clock.collectPending(),
  }).toStrictEqual({ mode: 'pty', alive: true, exit: null, timers: [] });
});

test('it refuses with stale_epoch an eject whose session another daemon took over, and keeps the terminal', async () => {
  const ctx = await setupTest({
    adapter: { ...buildStubHarnessAdapter(), headless: buildStubHeadlessTurns().headless },
  });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
    resume: toAgentSessionID('a-1'),
  });

  await waitFor(async () => {
    const fleet = await ctx.store.loadFleet();

    expect(fleet.map((entry) => entry.sessionID)).toContain(session.id);
  });

  seedLaterEpochSessionOwner(
    { dbPath: ctx.dbPath },
    { session_id: String(session.id), daemon_id: ctx.store.daemonID },
  );

  const ejected = ctx.handoff.yankSession(session.id, 'finish the review', () => true);

  await expect(ejected).rejects.toMatchObject({ code: 'stale_epoch' });

  expect({
    mode: session.mode,
    alive: session.pty !== null,
    exit: ctx.provider.harnesses[0]?.readExit(),
    timers: ctx.clock.collectPending(),
  }).toStrictEqual({ mode: 'pty', alive: true, exit: null, timers: [] });
});

test('it ends the handoff turn of an eject whose terminal exits while the turn is stored', async () => {
  const ctx = await setupTest({
    adapter: { ...buildStubHarnessAdapter(), headless: buildStubHeadlessTurns().headless },
  });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
    resume: toAgentSessionID('a-1'),
  });

  const addTurn = ctx.store.addTurn;

  spyOn(ctx.store, 'addTurn').mockImplementation(async (...args) => {
    ctx.provider.harnesses[0]?.emitExit({ exitCode: 0 });

    await waitFor(() => {
      expect(session.pty).toBeNull();
    });

    await addTurn(...args);
  });

  const ejected = await ctx.handoff.yankSession(session.id, 'finish the review', () => true);

  expect({ ejected, recorded: ctx.recordTurn.mock.calls }).toStrictEqual({
    ejected: 'missing',
    recorded: [
      [
        session.id,
        null,
        {
          kind: 'ended',
          number: 1,
          end: {
            kind: 'failed',
            reason: 'stopped',
            detail: 'the session left its terminal before the eject',
            usage: null,
          },
        },
      ],
    ],
  });
});

test('it kills the terminal of an ejected session before the eject settles', async () => {
  const ctx = await setupTest({
    adapter: { ...buildStubHarnessAdapter(), headless: buildStubHeadlessTurns().headless },
  });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
    resume: toAgentSessionID('a-1'),
  });

  const [terminal] = ctx.provider.harnesses;

  invariant(terminal);

  await ctx.handoff.yankSession(session.id, 'finish the review', () => true);

  await waitFor(
    () => {
      expect(terminal.readExit()).not.toBeNull();
    },
    { timeoutMs: 2000 },
  );
});

test('it refuses to eject a session whose agent runs no headless turns', async () => {
  const ctx = await setupTest({ adapter: buildStubHarnessAdapter() });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
    resume: toAgentSessionID('a-1'),
  });

  const ejected = await ctx.handoff.yankSession(session.id, 'finish the review', () => true);

  expect(ejected).toBe('unsupported');
});

test('it refuses to eject a session whose conversation its agent cannot resume', async () => {
  const ctx = await setupTest({
    adapter: {
      ...buildStubHarnessAdapter(),
      headless: buildStubHeadlessTurns().headless,
      canResume: () => false,
    },
  });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
  });

  const ejected = await ctx.handoff.yankSession(session.id, 'finish the review', () => true);

  expect(ejected).toBe('no_transcript');
  expect(session.mode).toBe('pty');
});

test('it refuses to eject a session the manager does not hold', async () => {
  const ctx = await setupTest({ adapter: buildStubHarnessAdapter() });

  const ejected = await ctx.handoff.yankSession(
    toSessionID('s-gone'),
    'finish the review',
    () => true,
  );

  expect(ejected).toBe('missing');
});

test('it starts a terminal that resumes an ended session and sizes it for its clients', async () => {
  const ctx = await setupTest({ adapter: buildStubHarnessAdapter() });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
    resume: toAgentSessionID('a-1'),
  });

  const [harness] = ctx.provider.harnesses;

  invariant(harness);

  harness.emitExit({ exitCode: 0 });

  await waitFor(() => {
    expect(session.pty).toBeNull();
  });

  const adopted = await ctx.handoff.adoptSession(session.id, 100, 30, null);

  const [, revived] = ctx.provider.harnesses;

  invariant(revived);

  expect(adopted).toBe('ok');
  expect(ctx.provider.harnesses).toHaveLength(2);

  expect({ cols: revived.spec.cols, rows: revived.spec.rows }).toStrictEqual({
    cols: 100,
    rows: 30,
  });

  expect(ctx.scheduleResize).toHaveBeenCalledExactlyOnceWith(session.id);
});

test('it stops the headless run of a session it adopts', async () => {
  const ctx = await setupTest({ adapter: buildStubHarnessAdapter() });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
    resume: toAgentSessionID('a-1'),
  });

  ctx.manager.yankHeadless(session.id);

  const runtime = ctx.runtimes.get(session.id);

  invariant(runtime);

  const stop = mock(() => Promise.resolve());

  runtime.headlessRun = { stop, abandon: () => {} };

  await ctx.handoff.adoptSession(session.id, 100, 30, null);

  expect(stop).toHaveBeenCalledOnce();
});

test('it refuses to adopt a session outside the access', async () => {
  const ctx = await setupTest({ adapter: buildStubHarnessAdapter() });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
    resume: toAgentSessionID('a-1'),
  });

  ctx.manager.yankHeadless(session.id);

  const access = buildTargetAccessFromGrants([
    { target: 'remote-vm', targetIdentity: 'remote-vm:elsewhere' },
  ]);

  const adopted = await ctx.handoff.adoptSession(session.id, 100, 30, access);

  expect(adopted).toBe('missing');
  expect(ctx.provider.harnesses).toHaveLength(1);
});

test('it refuses to adopt a session whose conversation its agent cannot resume', async () => {
  const ctx = await setupTest({
    adapter: { ...buildStubHarnessAdapter(), canResume: () => false },
  });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
  });

  const adopted = await ctx.handoff.adoptSession(session.id, 100, 30, null);

  expect(adopted).toBe('no_transcript');
});

test('it refuses to adopt a session whose agent now takes the broker credential on a target that reaches no broker, and starts no terminal', async () => {
  let isBrokered = false;

  const ctx = await setupTest({
    adapter: {
      ...buildStubHarnessAdapter(),
      findAuthSelection: () =>
        isBrokered
          ? {
              brokerRequired: true,
              gateway: {
                id: 'glm',
                baseURL: 'https://api.z.ai/api/anthropic',
                auth: { profiles: ['glm'], placeholderEnv: {} },
              },
              profiles: new Map(),
            }
          : null,
    },
  });

  const workspace = {
    repoURL: 'file:///src',
    sha: 'a'.repeat(40),
    ref: 'main',
    materializedAt: 1,
  };

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
    resume: toAgentSessionID('a-1'),
    materialize: () => Promise.resolve({ workspace, branch: null, withheldEnv: [] }),
  });

  const [harness] = ctx.provider.harnesses;

  invariant(harness);

  harness.emitExit({ exitCode: 0 });

  await waitFor(() => {
    expect(session.pty).toBeNull();
  });

  const recorded = await seedReadyMaterialization(
    { store: ctx.store, clock: ctx.clock },
    { sessionID: session.id, target: 'local', directory: ctx.directory, sourceKind: 'path' },
  );

  isBrokered = true;

  const adopted = ctx.handoff.adoptSession(session.id, 100, 30, null);

  await expect(adopted).rejects.toMatchObject({ code: 'auth_target_unsupported' });

  const stored = await ctx.store.readMaterialization(session.id);

  expect(ctx.provider.harnesses).toHaveLength(1);
  expect(session.workspace).toStrictEqual(workspace);
  expect(stored).toStrictEqual(recorded);
});

test('it refuses to eject a session that never reported an agent session id', async () => {
  const ctx = await setupTest({
    adapter: { ...buildStubHarnessAdapter(), headless: buildStubHeadlessTurns().headless },
  });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
  });

  const ejected = await ctx.handoff.yankSession(session.id, 'finish the review', () => true);

  expect({ ejected, mode: session.mode, recorded: ctx.recordTurn.mock.calls }).toStrictEqual({
    ejected: 'missing',
    mode: 'pty',
    recorded: [],
  });
});

test('it schedules no settle for a refused eject', async () => {
  const ctx = await setupTest({ adapter: buildStubHarnessAdapter() });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
    resume: toAgentSessionID('a-1'),
  });

  await ctx.handoff.yankSession(session.id, 'finish the review', () => true);

  expect(ctx.clock.collectPending()).toStrictEqual([]);
});

test('it schedules one settle of the eject delay for an eject it accepts', async () => {
  const ctx = await setupTest({
    adapter: { ...buildStubHarnessAdapter(), headless: buildStubHeadlessTurns().headless },
  });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
    resume: toAgentSessionID('a-1'),
  });

  await ctx.handoff.yankSession(session.id, 'finish the review', () => true);

  expect(ctx.clock.collectPending()).toStrictEqual([4000]);
});

test('it starts a terminal for a headless session whose turn ended, and lists it as working', async () => {
  const headless = buildStubHeadlessTurns();

  const ctx = await setupTest({
    startProcess: headless.startProcess,
    adapter: { ...buildStubHarnessAdapter(), headless: headless.headless },
  });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
    resume: toAgentSessionID('a-1'),
  });

  ctx.manager.yankHeadless(session.id);
  ctx.startTurn(session.id, 'keep going');

  const [run] = headless.turns;

  invariant(run);

  run.writeReading({
    kind: 'end',
    end: {
      kind: 'result',
      result: 'wrapped up cleanly',
      output: null,
      usage: buildMockTurnUsage(),
    },
  });

  run.exit(0);

  const adopted = await ctx.handoff.adoptSession(session.id, 90, 28, null);

  expect(adopted).toBe('ok');

  expect({ mode: session.mode, alive: session.pty !== null, state: session.state }).toStrictEqual({
    mode: 'pty',
    alive: true,
    state: 'working',
  });
});

test("it plans the terminal of an adopted headless session only once its running turn's process has exited", async () => {
  const headless = buildStubHeadlessTurns();
  const adapter = buildStubHarnessAdapter();
  const planSpawn = adapter.planSpawn;
  const exitedAtTerminalPlan: boolean[] = [];
  let isTurnExited = false;

  headless.holdKilledExits();

  const ctx = await setupTest({
    startProcess: headless.startProcess,
    adapter: {
      ...adapter,
      headless: headless.headless,
      planSpawn: (opts, session) => {
        exitedAtTerminalPlan.push(isTurnExited);

        return planSpawn(opts, session);
      },
    },
  });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
    resume: toAgentSessionID('a-1'),
  });

  exitedAtTerminalPlan.splice(0);
  ctx.manager.yankHeadless(session.id);
  ctx.startTurn(session.id, 'keep going');

  const [run] = headless.turns;

  invariant(run);

  const adopting = ctx.handoff.adoptSession(session.id, 90, 28, null);

  await expect(
    waitFor(
      () => {
        expect(exitedAtTerminalPlan).not.toBeEmpty();
      },
      { timeoutMs: 200 },
    ),
  ).toReject();

  isTurnExited = true;

  run.exit(null);

  expect({ adopted: await adopting, exitedAtTerminalPlan }).toStrictEqual({
    adopted: 'ok',
    exitedAtTerminalPlan: [true],
  });
});

test('it stops the headless run of a session whose adopt is refused while its terminal is set up', async () => {
  const headless = buildStubHeadlessTurns();
  let isRefusing = false;

  const ctx = await setupTest({
    startProcess: headless.startProcess,
    adapter: {
      ...buildStubHarnessAdapter(),
      headless: headless.headless,
      planSpawn: () => {
        if (isRefusing) {
          throw new AtcError('unsupported_operation', 'the agent refuses this start');
        }

        return { bin: 'stub-harness', args: [] };
      },
    },
  });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
    resume: toAgentSessionID('a-1'),
  });

  ctx.manager.yankHeadless(session.id);
  ctx.startTurn(session.id, 'keep going');

  isRefusing = true;

  const adopted = ctx.handoff.adoptSession(session.id, 80, 24, null);

  await expect(adopted).rejects.toMatchObject({ code: 'unsupported_operation' });

  expect(headless.turns.map((run) => run.isKilled())).toStrictEqual([true]);
  expect(session.mode).toBe('headless');
});

test('it keeps the headless run of a session whose adopt is refused for a plugin folder that is gone', async () => {
  const headless = buildStubHeadlessTurns();

  const ctx = await setupTest({
    startProcess: headless.startProcess,
    adapter: { ...buildStubHarnessAdapter(), headless: headless.headless },
  });

  const folder = join(ctx.directory, 'plugins', 'band');

  mkdirSync(folder, { recursive: true });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
    resume: toAgentSessionID('a-1'),
    overrides: { pluginDirs: [folder] },
  });

  ctx.manager.yankHeadless(session.id);
  ctx.startTurn(session.id, 'keep going');

  rmSync(folder, { recursive: true });

  const adopted = ctx.handoff.adoptSession(session.id, 80, 24, null);

  await expect(adopted).rejects.toMatchObject({
    code: 'bad_args',
    message: `plugin folder '${folder}' does not exist`,
  });

  expect(headless.turns.map((run) => run.isKilled())).toStrictEqual([false]);
  expect(session.mode).toBe('headless');
});

test("it keeps the headless run of a session whose adopt is refused for a plugin folder the agent's config sets that is gone", async () => {
  const headless = buildStubHeadlessTurns();
  const plugins = createTempDir('atc-handoff-plugins-');
  const folder = join(plugins.path, 'shared');

  mkdirSync(folder);

  const ctx = await setupTest({
    startProcess: headless.startProcess,
    adapter: {
      ...buildStubHarnessAdapter(),
      headless: headless.headless,
      profile: buildMockAgentProfile({ pluginDirs: [folder] }),
    },
  });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
    resume: toAgentSessionID('a-1'),
  });

  ctx.manager.yankHeadless(session.id);
  ctx.startTurn(session.id, 'keep going');

  rmSync(folder, { recursive: true });

  const adopted = ctx.handoff.adoptSession(session.id, 80, 24, null);

  await expect(adopted).rejects.toMatchObject({
    code: 'bad_args',
    message: `plugin folder '${folder}' does not exist`,
  });

  expect(headless.turns.map((run) => run.isKilled())).toStrictEqual([false]);
  expect(session.mode).toBe('headless');
});

test('it keeps the terminal of a session whose eject is refused for a plugin folder that is gone', async () => {
  const ctx = await setupTest({
    adapter: { ...buildStubHarnessAdapter(), headless: buildStubHeadlessTurns().headless },
  });

  const folder = join(ctx.directory, 'plugins', 'band');

  mkdirSync(folder, { recursive: true });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
    resume: toAgentSessionID('a-1'),
    overrides: { pluginDirs: [folder] },
  });

  rmSync(folder, { recursive: true });

  await expect(ctx.handoff.yankSession(session.id, 'keep going', () => true)).rejects.toMatchObject(
    {
      code: 'bad_args',
      message: `plugin folder '${folder}' does not exist`,
    },
  );

  expect(session.mode).toBe('pty');
  expect(session.pty).not.toBeNull();
});
