import { expect, test } from 'bun:test';
import { join } from 'node:path';
import { buildStubClock } from '@atc/core/test-utils/build-stub-clock';
import { openTestStateStore } from '@atc/store/test-utils/open-test-state-store';
import { toSessionID } from '@atcx/contract';
import { createBackgroundWork } from '@zgeoff/std';
import { registerTestCleanup, waitFor } from '@zgeoff/testing';
import { createTempDir } from '@zgeoff/testing/fs';
import { startEventSweep } from './start-event-sweep';

async function setupTest() {
  const temporaryDirectory = createTempDir('atc-event-sweep-');
  const dbPath = join(temporaryDirectory.path, 'state.db');

  const store = await openTestStateStore(dbPath);

  registerTestCleanup(() => store.stop());

  const clock = buildStubClock(Date.parse('2026-03-01T00:00:00.000Z'));
  const sweepClock = buildStubClock(0);
  const background = createBackgroundWork({ onError: console.error });

  return { store, clock, sweepClock, background };
}

test('it removes the trail rows past their age when it starts', async () => {
  const ctx = await setupTest();

  await ctx.store.recordEvent(
    { atcId: toSessionID('s-1'), event: 'Stop', payload: {} },
    { kind: 'done' },
    ctx.clock.now() - 40 * 24 * 60 * 60 * 1000,
  );

  await ctx.store.recordEvent(
    { atcId: toSessionID('s-1'), event: 'Stop', payload: {} },
    { kind: 'done' },
    ctx.clock.now() - 60_000,
  );

  const stop = await startEventSweep({
    store: ctx.store,
    clock: ctx.clock,
    sweepClock: ctx.sweepClock,
    background: ctx.background,
  });

  registerTestCleanup(stop);

  const rows = await ctx.store.readLatestEvents(10, null);

  expect(rows).toHaveLength(1);
});

test('it removes the trail rows past their age again once an hour', async () => {
  const ctx = await setupTest();

  const stop = await startEventSweep({
    store: ctx.store,
    clock: ctx.clock,
    sweepClock: ctx.sweepClock,
    background: ctx.background,
  });

  registerTestCleanup(stop);

  await ctx.store.recordEvent(
    { atcId: toSessionID('s-1'), event: 'Stop', payload: {} },
    { kind: 'done' },
    ctx.clock.now() - 40 * 24 * 60 * 60 * 1000,
  );

  ctx.sweepClock.advance(60 * 60 * 1000);

  await waitFor(async () => {
    const rows = await ctx.store.readLatestEvents(10, null);

    expect(rows).toBeEmpty();
  });
});

test('it schedules no further sweep once stopped', async () => {
  const ctx = await setupTest();

  const stop = await startEventSweep({
    store: ctx.store,
    clock: ctx.clock,
    sweepClock: ctx.sweepClock,
    background: ctx.background,
  });

  stop();

  expect(ctx.sweepClock.collectPending()).toBeEmpty();
});
