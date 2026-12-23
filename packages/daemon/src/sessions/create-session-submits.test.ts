import { expect, mock, test } from 'bun:test';
import { join } from 'node:path';
import { openTestStateStore } from '@atc/store/test-utils/open-test-state-store';
import { toAgentSessionID, toSessionID } from '@atcx/contract';
import type { SessionID } from '@atcx/contract';
import { systemClock } from '@zgeoff/std';
import { registerTestCleanup } from '@zgeoff/testing';
import { createTempDir } from '@zgeoff/testing/fs';
import { buildMockExecutionTarget } from '../test-utils/build-mock-execution-target';
import { buildStubHarnessAdapter } from '../test-utils/build-stub-harness-adapter';
import { buildStubMemoryProvider } from '../test-utils/build-stub-memory-provider';
import { createIdempotencyLedger } from '../transport/create-idempotency-ledger';
import { createSessionInput } from './create-session-input';
import { createSessionManager } from './create-session-manager';
import { createSessionRuntime } from './create-session-runtime';
import type { SessionRuntime } from './create-session-runtime';
import { createSessionSubmits } from './create-session-submits';
import { createSessionTurns } from './create-session-turns';
import { MENU_TIMING } from './menu-terminal';

async function setupTest() {
  const temporaryDirectory = createTempDir('atc-session-submits-');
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

  const turns = createSessionTurns({
    manager,
    store,
    findRuntime: (id) => runtimes.get(id),
    startTurn,
    recordTurn: () => Promise.resolve(),
  });

  const input = createSessionInput({
    manager,
    clock: systemClock,
    findRuntime: (id) => runtimes.get(id),
    menuTiming: MENU_TIMING,
    turns,
  });

  const submits = createSessionSubmits({
    input,
    store,
    ledger: createIdempotencyLedger(store, 'local', () => {}, systemClock),
  });

  return { directory: temporaryDirectory.path, manager, startTurn, submits };
}

test('it answers a resent keyed submit with the same turn, and queues no second turn', async () => {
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

  const keyed = { key: 'k-1', payloadHash: 'h-1' };

  const first = await ctx.submits.submitSessionLine(session.id, 'run the tests', keyed, () => true);

  const resent = await ctx.submits.submitSessionLine(
    session.id,
    'run the tests',
    keyed,
    () => true,
  );

  expect({ first, resent, started: ctx.startTurn.mock.calls.length }).toStrictEqual({
    first: { turn: 1 },
    resent: { turn: 1 },
    started: 1,
  });
});

test('it refuses a replay-only submit under a key it never saw as idempotency_key_unknown', async () => {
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

  const submitted = ctx.submits.submitSessionLine(
    session.id,
    'run the tests',
    {
      key: 'k-unseen',
      payloadHash: 'h-1',
      replayOnly: true,
    },
    () => true,
  );

  await expect(submitted).rejects.toMatchObject({ code: 'idempotency_key_unknown' });
});

test('it answers a keyed submit to a missing session with its refusal, and frees the key', async () => {
  const ctx = await setupTest();

  const keyed = { key: 'k-2', payloadHash: 'h-2' };

  const refused = await ctx.submits.submitSessionLine(
    toSessionID('s-gone'),
    'hello',
    keyed,
    () => true,
  );

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
    resume: toAgentSessionID('a-1'),
  });

  ctx.manager.yankHeadless(session.id);

  const retried = await ctx.submits.submitSessionLine(session.id, 'hello', keyed, () => true);

  expect({ refused, retried }).toStrictEqual({ refused: 'missing', retried: { turn: 1 } });
});
