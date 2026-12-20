import { expect, mock, test } from 'bun:test';
import { buildStubClock } from '@atc/core/test-utils/build-stub-clock';
import type { HostState } from '@atc/plugin-api';
import { toSessionID } from '@atcx/contract';
import { waitFor } from '@zgeoff/testing';
import { buildMockSession } from '../test-utils/build-mock-session';
import { buildStubLog } from '../test-utils/build-stub-log';
import { buildStubMemoryProvider } from '../test-utils/build-stub-memory-provider';
import type { HostStateManager } from './run-host-state-reads';
import type { Session } from './session';
import { startHostStateReads } from './start-host-state-reads';

function setupTest() {
  const clock = buildStubClock(0);
  const recorder = buildStubLog();
  const sessions: Session[] = [];
  const hostReads: string[] = [];
  let hostState: Promise<HostState> = Promise.resolve('asleep');
  let refusalError: Error | null = null;

  const provider = buildStubMemoryProvider({
    readHostState: (host, signal) => {
      hostReads.push(host);

      // A provider ends an aborted read at once, as a real provider's request does.
      return Promise.race([
        hostState,
        new Promise<never>((_resolve, reject) => {
          signal.addEventListener('abort', () => {
            reject(new Error('the read was aborted'));
          });
        }),
      ]);
    },
  });

  const updateHeadlessLifecycle = mock<HostStateManager['updateHeadlessLifecycle']>();

  const manager: HostStateManager = {
    sessions,
    findProvider: () => provider,
    findExecutionRefusal: () => {
      if (refusalError !== null) {
        throw refusalError;
      }

      return null;
    },
    updateHeadlessLifecycle,
    log: recorder.log,
  };

  return {
    clock,
    sessions,
    hostReads,
    logged: recorder.lines,
    updateHeadlessLifecycle,
    reads: startHostStateReads(manager, clock),
    holdHostState: () => {
      const held = Promise.withResolvers<HostState>();

      hostState = held.promise;

      return held;
    },
    breakPasses: (error: Error) => {
      refusalError = error;
    },
  };
}

test('it schedules no read while no host holds a headless session', () => {
  const ctx = setupTest();

  ctx.sessions.push(buildMockSession({ mode: 'pty' }));
  ctx.reads.arm();

  expect(ctx.clock.collectPending()).toStrictEqual([]);
});

test("it reads a headless session's host once the interval passes, and schedules the next read after it", async () => {
  const ctx = setupTest();

  ctx.sessions.push(
    buildMockSession({ id: toSessionID('s-1'), mode: 'headless', keptHeadless: true }),
  );

  ctx.reads.arm();
  ctx.clock.advance(15_000);

  await waitFor(() => {
    expect(ctx.clock.collectPending()).toStrictEqual([15_000]);
  });

  expect({
    reads: ctx.hostReads,
    updates: ctx.updateHeadlessLifecycle.mock.calls,
  }).toStrictEqual({ reads: ['s-1'], updates: [[toSessionID('s-1'), { vm: 'asleep' }]] });
});

test('it starts no second read while a read is under way', () => {
  const ctx = setupTest();

  ctx.sessions.push(buildMockSession({ mode: 'headless', keptHeadless: true }));
  ctx.holdHostState();
  ctx.reads.arm();
  ctx.clock.advance(15_000);
  ctx.reads.arm();

  expect(ctx.clock.collectPending()).toStrictEqual([10_000]);
});

test('it logs a pass that fails, and schedules the next one', async () => {
  const ctx = setupTest();

  ctx.sessions.push(buildMockSession({ mode: 'headless', keptHeadless: true }));
  ctx.breakPasses(new Error('the registry broke'));
  ctx.reads.arm();
  ctx.clock.advance(15_000);

  await waitFor(() => {
    expect(ctx.clock.collectPending()).toStrictEqual([15_000]);
  });

  expect(ctx.logged).toStrictEqual([
    "atc could not finish reading the state of its headless sessions' hosts: the registry broke",
  ]);
});

test('it aborts the read under way when it stops, settles once that read has, and reads nothing after', async () => {
  const ctx = setupTest();

  ctx.sessions.push(buildMockSession({ mode: 'headless', keptHeadless: true }));
  ctx.holdHostState();
  ctx.reads.arm();
  ctx.clock.advance(15_000);

  await ctx.reads.stop();

  ctx.reads.arm();
  ctx.clock.advance(30_000);

  expect({
    reads: ctx.hostReads.length,
    pending: ctx.clock.collectPending(),
    updates: ctx.updateHeadlessLifecycle.mock.calls,
  }).toStrictEqual({ reads: 1, pending: [], updates: [] });
});
