import { expect, test } from 'bun:test';
import { toSessionID } from '@atcx/contract';
import { isSpawnedByPrincipal } from './is-spawned-by-principal';

function setupTest() {
  return {
    ids: {
      root: toSessionID('s-root'),
      child: toSessionID('s-child'),
      grandchild: toSessionID('s-grandchild'),
      unknown: toSessionID('s-unknown'),
    },
  };
}

test('it counts a session that the principal spawned', () => {
  const ctx = setupTest();

  const sessions = [
    { id: ctx.ids.root, parent: null, spawner: null, spawnerPrincipal: 'service:ledger' },
  ];

  expect(isSpawnedByPrincipal(sessions, ctx.ids.root, 'service:ledger')).toBe(true);
});

test('it counts a sub-session of a session that the principal spawned', () => {
  const ctx = setupTest();

  const sessions = [
    { id: ctx.ids.root, parent: null, spawner: null, spawnerPrincipal: 'service:ledger' },
    { id: ctx.ids.child, parent: ctx.ids.root, spawner: null },
  ];

  expect(isSpawnedByPrincipal(sessions, ctx.ids.child, 'service:ledger')).toBe(true);
});

test('it counts a session that a session of the tree spawned', () => {
  const ctx = setupTest();

  const sessions = [
    { id: ctx.ids.root, parent: null, spawner: null, spawnerPrincipal: 'service:ledger' },
    { id: ctx.ids.child, parent: ctx.ids.root, spawner: null },
    { id: ctx.ids.grandchild, parent: ctx.ids.root, spawner: ctx.ids.child },
  ];

  expect(isSpawnedByPrincipal(sessions, ctx.ids.grandchild, 'service:ledger')).toBe(true);
});

test('it refuses a session that another principal spawned', () => {
  const ctx = setupTest();

  const sessions = [
    { id: ctx.ids.root, parent: null, spawner: null, spawnerPrincipal: 'service:ledger' },
  ];

  expect(isSpawnedByPrincipal(sessions, ctx.ids.root, 'service:audit')).toBe(false);
});

test('it refuses a session that no principal spawned', () => {
  const ctx = setupTest();

  expect(
    isSpawnedByPrincipal(
      [{ id: ctx.ids.root, parent: null, spawner: null }],
      ctx.ids.root,
      'service:ledger',
    ),
  ).toBe(false);
});

test('it refuses an unknown session', () => {
  const ctx = setupTest();

  expect(isSpawnedByPrincipal([], ctx.ids.unknown, 'service:ledger')).toBe(false);
});

test('it ends on a loop of parent links', () => {
  const ctx = setupTest();

  const sessions = [
    { id: ctx.ids.root, parent: ctx.ids.child, spawner: null },
    { id: ctx.ids.child, parent: ctx.ids.root, spawner: null },
  ];

  expect(isSpawnedByPrincipal(sessions, ctx.ids.root, 'service:ledger')).toBe(false);
});
