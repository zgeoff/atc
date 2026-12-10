import { expect, test } from 'bun:test';
import { toSessionID } from '@atcx/contract';
import type { HarnessRelay } from '../index';
import { buildStubSessionStore } from './build-stub-session-store';

function setupTest() {
  const relay: HarnessRelay = {
    onLine: () => {},
    onClose: () => {},
    onEnd: () => {},
    writeLine: () => Promise.resolve(),
    close: () => {},
  };

  return {
    relay,
    turns: { isCurrent: () => true },
    store: buildStubSessionStore('{"kind":"stub-store"}'),
  };
}

test('it takes a connection whose first line is its hello, and records it', () => {
  const ctx = setupTest();
  const taken = ctx.store.openConnection('{"kind":"stub-store"}', ctx.relay, ctx.turns);

  expect({ taken, connections: ctx.store.connections }).toStrictEqual({
    taken: true,
    connections: [{ firstLine: '{"kind":"stub-store"}', relay: ctx.relay, turns: ctx.turns }],
  });
});

test('it leaves a connection with another first line', () => {
  const ctx = setupTest();
  const taken = ctx.store.openConnection('{"event":"Stop"}', ctx.relay, ctx.turns);

  expect({ taken, connections: ctx.store.connections }).toStrictEqual({
    taken: false,
    connections: [],
  });
});

test('it records each session whose store the daemon removes', async () => {
  const ctx = setupTest();

  await ctx.store.removeStore(toSessionID('s_one'));

  expect(ctx.store.removed).toStrictEqual([toSessionID('s_one')]);
});

test('it counts each close', async () => {
  const ctx = setupTest();

  await ctx.store.close();

  expect(ctx.store.closed.count).toBe(1);
});
