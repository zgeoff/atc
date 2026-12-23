import { expect, mock, spyOn, test } from 'bun:test';
import { join } from 'node:path';
import { PROMPT_PREVIEW_LENGTH } from '@atc/plugin-api';
import type { AdapterEvent } from '@atc/protocol';
import type { TurnRecord } from '@atc/store';
import { openTestStateStore } from '@atc/store/test-utils/open-test-state-store';
import { toAgentSessionID } from '@atcx/contract';
import type { SessionID, TurnEnd } from '@atcx/contract';
import { registerTestCleanup, waitFor } from '@zgeoff/testing';
import { createTempDir } from '@zgeoff/testing/fs';
import invariant from 'tiny-invariant';
import { buildMockExecutionTarget } from '../test-utils/build-mock-execution-target';
import { buildStubHarnessAdapter } from '../test-utils/build-stub-harness-adapter';
import { buildStubMemoryProvider } from '../test-utils/build-stub-memory-provider';
import { createSessionManager } from './create-session-manager';
import { createSessionRuntime } from './create-session-runtime';
import type { SessionRuntime } from './create-session-runtime';
import { createSessionTurns } from './create-session-turns';

async function setupTest() {
  const temporaryDirectory = createTempDir('atc-session-turns-');
  const dbPath = join(temporaryDirectory.path, 'state.db');

  const store = await openTestStateStore(dbPath);

  registerTestCleanup(() => store.stop());

  const runtimes = new Map<SessionID, SessionRuntime>();

  const manager = createSessionManager({
    legacyBrokerPlaceholders: [],
    fallback: null,
    store,
    statusPath: join(temporaryDirectory.path, 'status.json'),
    adapters: [buildStubHarnessAdapter()],
    targets: [
      buildMockExecutionTarget({
        id: 'local',
        identity: 'local-pty:test',
        provider: buildStubMemoryProvider({ kind: 'local-pty' }),
      }),
    ],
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

  const startTurn = mock<
    (sessionID: SessionID, number: number, prompt: string, onEnded: () => void) => boolean
  >(() => true);

  const recordTurn = mock<
    (sessionID: SessionID, ev: Readonly<AdapterEvent> | null, turn: TurnRecord) => Promise<void>
  >(() => Promise.resolve());

  const turns = createSessionTurns({
    manager,
    store,
    findRuntime: (id) => runtimes.get(id),
    startTurn,
    recordTurn,
  });

  return {
    directory: temporaryDirectory.path,
    store,
    manager,
    runtimes,
    startTurn,
    recordTurn,
    turns,
  };
}

test('it numbers the turns of a session from 1 in the order they arrive', async () => {
  const ctx = await setupTest();

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
  });

  const numbers = await Promise.all([
    ctx.turns.addTurn(session.id, 'first', null),
    ctx.turns.addTurn(session.id, 'second', null),
  ]);

  expect(numbers).toStrictEqual([1, 2]);
});

test('it starts no headless turn queued behind a reserved turn that is not stored yet', async () => {
  const ctx = await setupTest();

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
    resume: toAgentSessionID('a-1'),
  });

  ctx.manager.yankHeadless(session.id);

  const reserved = ctx.turns.reserveTurn(session.id, 'first');

  const later = await ctx.turns.addTurn(session.id, 'second', null);

  expect({
    numbers: [reserved.number, later],
    started: ctx.startTurn.mock.calls,
  }).toStrictEqual({ numbers: [1, 2], started: [] });
});

test('it starts a reserved headless turn once it is stored, ahead of a turn queued behind it', async () => {
  const ctx = await setupTest();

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

  ctx.startTurn.mockImplementation(() => {
    runtime.headlessRun = { stop: () => Promise.resolve(), abandon: () => {} };

    return true;
  });

  const reserved = ctx.turns.reserveTurn(session.id, 'first');

  await ctx.turns.addTurn(session.id, 'second', null);
  await reserved.write(null);

  expect(ctx.startTurn.mock.calls.map(([, number, prompt]) => [number, prompt])).toStrictEqual([
    [1, 'first'],
  ]);
});

test('it stores a turn with the effect ref of the submit that queued it', async () => {
  const ctx = await setupTest();

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
  });

  await ctx.turns.addTurn(session.id, 'first', 'turn-e1');

  const stored = await ctx.store.readTurnByEffect('turn-e1');

  expect(stored).toStrictEqual({ sessionID: session.id, number: 1 });
});

test("it runs a headless session's queued turns in order, each once the one before it ends", async () => {
  const ctx = await setupTest();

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

  const ends: (() => void)[] = [];

  ctx.startTurn.mockImplementation((_sessionID, _number, _prompt, onEnded) => {
    runtime.headlessRun = { stop: () => Promise.resolve(), abandon: () => {} };

    ends.push(onEnded);

    return true;
  });

  await ctx.turns.addTurn(session.id, 'first', null);
  await ctx.turns.addTurn(session.id, 'second', null);

  runtime.headlessRun = null;
  ends[0]?.();

  await waitFor(() => {
    expect(ctx.startTurn.mock.calls.map(([, number, prompt]) => [number, prompt])).toStrictEqual([
      [1, 'first'],
      [2, 'second'],
    ]);
  });
});

test('it ends a headless turn that cannot start as failed, and runs the next one', async () => {
  const ctx = await setupTest();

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

  runtime.headlessRun = { stop: () => Promise.resolve(), abandon: () => {} };

  await ctx.turns.addTurn(session.id, 'first', null);

  runtime.headlessRun = null;

  ctx.startTurn.mockReturnValueOnce(false);

  await ctx.turns.addTurn(session.id, 'second', null);

  expect({
    started: ctx.startTurn.mock.calls.map(([, number]) => number),
    recorded: ctx.recordTurn.mock.calls,
  }).toStrictEqual({
    started: [1, 2],
    recorded: [
      [
        session.id,
        null,
        {
          kind: 'ended',
          number: 1,
          end: {
            kind: 'failed',
            reason: 'process_lost',
            detail: 'the session could not start the turn',
            usage: null,
          },
        },
      ],
    ],
  });
});

test("it starts a terminal's prompt as its oldest queued turn", async () => {
  const ctx = await setupTest();

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
  });

  await ctx.turns.addTurn(session.id, 'fix the build', null);

  ctx.turns.applyTerminalEvent(session.id, { kind: 'working', message: 'fix the build' });

  expect(ctx.recordTurn.mock.calls).toStrictEqual([
    [session.id, null, { kind: 'started', number: 1, prompt: 'fix the build' }],
  ]);
});

test('it numbers a typed prompt after the last turn and ends it when the agent is done', async () => {
  const ctx = await setupTest();

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
  });

  ctx.turns.applyTerminalEvent(session.id, { kind: 'working', message: 'typed by hand' });
  ctx.turns.applyTerminalEvent(session.id, { kind: 'done' });

  expect(ctx.recordTurn.mock.calls).toStrictEqual([
    [session.id, null, { kind: 'started', number: 1, prompt: 'typed by hand' }],
    [session.id, null, { kind: 'ended', number: 1, end: { kind: 'done' } }],
  ]);
});

test("it starts a terminal's queued turn when the agent reports its prompt with other line breaks and edge spaces", async () => {
  const ctx = await setupTest();

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
  });

  await ctx.turns.addTurn(session.id, 'fix the build\r\nthen run the tests  ', null);

  ctx.turns.applyTerminalEvent(session.id, {
    kind: 'working',
    message: 'fix the build\nthen run the tests',
  });

  expect(ctx.recordTurn.mock.calls).toStrictEqual([
    [
      session.id,
      null,
      { kind: 'started', number: 1, prompt: 'fix the build\r\nthen run the tests  ' },
    ],
  ]);
});

test("it starts a terminal's queued turn when the agent reports only the first characters of its long prompt", async () => {
  const ctx = await setupTest();

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
  });

  const prompt = `rename the parser module and update every import of it ${'across the repo '.repeat(4)}`;

  await ctx.turns.addTurn(session.id, prompt, null);

  ctx.turns.applyTerminalEvent(session.id, {
    kind: 'working',
    message: prompt.slice(0, PROMPT_PREVIEW_LENGTH),
  });

  expect(ctx.recordTurn.mock.calls).toStrictEqual([
    [session.id, null, { kind: 'started', number: 1, prompt }],
  ]);
});

test("it ends a terminal's turn as failed when the agent reports an error", async () => {
  const ctx = await setupTest();

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
  });

  ctx.turns.applyTerminalEvent(session.id, { kind: 'working', message: 'deploy it' });
  ctx.turns.applyTerminalEvent(session.id, { kind: 'error', message: 'rate limited' });

  expect(ctx.recordTurn.mock.lastCall).toStrictEqual([
    session.id,
    null,
    {
      kind: 'ended',
      number: 1,
      end: { kind: 'failed', reason: 'agent_error', detail: 'rate limited', usage: null },
    },
  ]);
});

test("it ends a terminal's running turn as done when the next prompt starts before its end", async () => {
  const ctx = await setupTest();

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
  });

  ctx.turns.applyTerminalEvent(session.id, { kind: 'working', message: 'first' });
  ctx.turns.applyTerminalEvent(session.id, { kind: 'working', message: 'second' });

  expect(ctx.recordTurn.mock.calls.slice(1)).toStrictEqual([
    [session.id, null, { kind: 'ended', number: 1, end: { kind: 'done' } }],
    [session.id, null, { kind: 'started', number: 2, prompt: 'second' }],
  ]);
});

test("it ends a terminal's running and queued turns with the end it is given", async () => {
  const ctx = await setupTest();

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
  });

  await ctx.turns.addTurn(session.id, 'first', null);
  await ctx.turns.addTurn(session.id, 'second', null);

  ctx.turns.applyTerminalEvent(session.id, { kind: 'working', message: 'first' });

  const end = {
    kind: 'failed',
    reason: 'stopped',
    detail: 'the turn was stopped',
    usage: null,
  } as const;

  ctx.turns.endOpenTurns(session.id, end);

  expect(ctx.recordTurn.mock.calls.slice(1)).toStrictEqual([
    [session.id, null, { kind: 'ended', number: 1, end }],
    [session.id, null, { kind: 'ended', number: 2, end }],
  ]);
});

test("it leaves a headless session's queued turns to the stop of its own run", async () => {
  const ctx = await setupTest();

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

  runtime.headlessRun = { stop: () => Promise.resolve(), abandon: () => {} };

  await ctx.turns.addTurn(session.id, 'first', null);

  ctx.turns.endOpenTurns(session.id, { kind: 'done' });

  expect({ recorded: ctx.recordTurn.mock.calls, queued: runtime.queuedTurns }).toStrictEqual({
    recorded: [],
    queued: [{ number: 1, prompt: 'first', isHandoff: false, isStored: true }],
  });
});

test("it ends an ejected session's terminal turn with the end it is given", async () => {
  const ctx = await setupTest();

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
    resume: toAgentSessionID('a-1'),
  });

  ctx.turns.applyTerminalEvent(session.id, { kind: 'working', message: 'typed by hand' });
  ctx.manager.yankHeadless(session.id);

  const end = {
    kind: 'failed',
    reason: 'stopped',
    detail: 'the turn was stopped',
    usage: null,
  } as const;

  ctx.turns.endOpenTurns(session.id, end);

  expect(ctx.recordTurn.mock.calls.slice(1)).toStrictEqual([
    [session.id, null, { kind: 'ended', number: 1, end }],
  ]);
});

test('it starts no headless turn whose store write is still pending when the turn before it ends', async () => {
  const ctx = await setupTest();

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

  const ends: (() => void)[] = [];

  ctx.startTurn.mockImplementation((_sessionID, _number, _prompt, onEnded) => {
    runtime.headlessRun = { stop: () => Promise.resolve(), abandon: () => {} };

    ends.push(onEnded);

    return true;
  });

  await ctx.turns.addTurn(session.id, 'first', 'turn-e1');

  const second = ctx.turns.addTurn(session.id, 'second', 'turn-e1');

  runtime.headlessRun = null;
  ends[0]?.();

  await Promise.allSettled([second]);

  expect(ctx.startTurn.mock.calls.map(([, number]) => number)).toStrictEqual([1]);
});

test('it tries to sleep the host of a headless session when the write of its queued turn fails', async () => {
  const ctx = await setupTest();

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
    resume: toAgentSessionID('a-1'),
  });

  ctx.manager.yankHeadless(session.id);

  const sleep = spyOn(ctx.manager, 'sleepHeadlessHost').mockResolvedValue();

  spyOn(ctx.store, 'addTurn').mockRejectedValue(new Error('the disk is full'));

  const runtime = ctx.runtimes.get(session.id);

  invariant(runtime);

  const added = ctx.turns.addTurn(session.id, 'first', null);

  await expect(added).rejects.toThrow('the disk is full');

  expect({ slept: sleep.mock.calls, queued: runtime.queuedTurns }).toStrictEqual({
    slept: [[session]],
    queued: [],
  });
});

test("it gives a person's typed prompt its own number while a submitted line waits for the agent", async () => {
  const ctx = await setupTest();

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
  });

  await ctx.turns.addTurn(session.id, 'submitted line', null);

  ctx.turns.applyTerminalEvent(session.id, { kind: 'working', message: 'typed by hand' });
  ctx.turns.applyTerminalEvent(session.id, { kind: 'done' });
  ctx.turns.applyTerminalEvent(session.id, { kind: 'working', message: 'submitted line' });

  expect(ctx.recordTurn.mock.calls).toStrictEqual([
    [session.id, null, { kind: 'started', number: 2, prompt: 'typed by hand' }],
    [session.id, null, { kind: 'ended', number: 2, end: { kind: 'done' } }],
    [session.id, null, { kind: 'started', number: 1, prompt: 'submitted line' }],
  ]);
});

test("it gives a terminal's typed prompt its own number when it matches a queued handoff prompt", async () => {
  const ctx = await setupTest();

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
  });

  await ctx.turns.addHandoffTurn(session.id, 'finish the review');

  ctx.turns.applyTerminalEvent(session.id, { kind: 'working', message: 'finish the review' });

  expect({
    recorded: ctx.recordTurn.mock.calls,
    queued: ctx.runtimes.get(session.id)?.queuedTurns,
  }).toStrictEqual({
    recorded: [[session.id, null, { kind: 'started', number: 2, prompt: 'finish the review' }]],
    queued: [{ number: 1, prompt: 'finish the review', isHandoff: true, isStored: true }],
  });
});

test('it starts no headless turn while an eject waits, and runs the queue in order once asked', async () => {
  const ctx = await setupTest();

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
    resume: toAgentSessionID('a-1'),
  });

  await ctx.turns.addHandoffTurn(session.id, 'finish the review');

  ctx.manager.yankHeadless(session.id);

  const runtime = ctx.runtimes.get(session.id);

  invariant(runtime);

  runtime.pendingEject = {
    settle: () => {},
    stop: () => {},
    cancel: () => {},
    adopt: () => () => {},
  };

  await ctx.turns.addTurn(session.id, 'then run the tests', null);

  const heldStarts = ctx.startTurn.mock.calls.length;

  runtime.pendingEject = null;

  ctx.turns.runQueuedTurns(session.id);

  expect({
    heldStarts,
    started: ctx.startTurn.mock.calls.map(([, number, prompt]) => [number, prompt]),
  }).toStrictEqual({
    heldStarts: 0,
    started: [
      [1, 'finish the review'],
      [2, 'then run the tests'],
    ],
  });
});

test('it ends every queued turn of a session with the end it is given', async () => {
  const ctx = await setupTest();

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
  });

  await ctx.turns.addHandoffTurn(session.id, 'finish the review');
  await ctx.turns.addTurn(session.id, 'then run the tests', null);

  const end: TurnEnd = {
    kind: 'failed',
    reason: 'stopped',
    detail: 'the turn was stopped',
    usage: null,
  };

  ctx.turns.endQueuedTurns(session.id, end);

  expect({
    recorded: ctx.recordTurn.mock.calls,
    queued: ctx.runtimes.get(session.id)?.queuedTurns,
  }).toStrictEqual({
    recorded: [
      [session.id, null, { kind: 'ended', number: 1, end }],
      [session.id, null, { kind: 'ended', number: 2, end }],
    ],
    queued: [],
  });
});

test('it ends a turn that the queue ends while the store still writes it, once the store holds it', async () => {
  const ctx = await setupTest();

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
  });

  const addTurn = ctx.store.addTurn;
  const stored = Promise.withResolvers<void>();

  spyOn(ctx.store, 'addTurn').mockImplementationOnce(async (...args) => {
    await stored.promise;
    await addTurn(...args);
  });

  const added = ctx.turns.addHandoffTurn(session.id, 'finish the review');

  const end: TurnEnd = {
    kind: 'failed',
    reason: 'stopped',
    detail: 'the turn was stopped',
    usage: null,
  };

  ctx.turns.endQueuedTurns(session.id, end);

  const endedBeforeStore = ctx.recordTurn.mock.calls.length;

  stored.resolve();

  await added;

  expect({ endedBeforeStore, recorded: ctx.recordTurn.mock.calls }).toStrictEqual({
    endedBeforeStore: 0,
    recorded: [[session.id, null, { kind: 'ended', number: 1, end }]],
  });
});
