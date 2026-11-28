import { expect, test } from 'bun:test';
import { buildMockSortableSessionView } from '../test-utils/build-mock-sortable-session-view';
import { sortSessionViews } from './sort-session-views';

test('it leads with pinned sessions in most-recently-attached order', () => {
  const fleet = [
    buildMockSortableSessionView({ id: 'busy', state: 'working', lastAttachedAt: 9 }),
    buildMockSortableSessionView({
      id: 'pinned-old',
      state: 'working',
      pinned: true,
      lastAttachedAt: 1,
    }),
    buildMockSortableSessionView({ id: 'urgent', state: 'blocked', lastAttachedAt: 5 }),
    buildMockSortableSessionView({
      id: 'pinned-new',
      state: 'done',
      pinned: true,
      lastAttachedAt: 2,
    }),
  ];

  const ids = sortSessionViews(fleet).map((session) => session.id);

  expect(ids).toStrictEqual(['pinned-new', 'pinned-old', 'urgent', 'busy']);
});

test('it orders every state: blocked, error, done, working, idle, exited, unknown', () => {
  const fleet = [
    buildMockSortableSessionView({ id: 'unknown', state: 'unknown' }),
    buildMockSortableSessionView({ id: 'exited', state: 'exited' }),
    buildMockSortableSessionView({ id: 'idle', state: 'idle' }),
    buildMockSortableSessionView({ id: 'working', state: 'working' }),
    buildMockSortableSessionView({ id: 'done', state: 'done' }),
    buildMockSortableSessionView({ id: 'error', state: 'error' }),
    buildMockSortableSessionView({ id: 'blocked', state: 'blocked' }),
  ];

  const ids = sortSessionViews(fleet).map((session) => session.id);

  expect(ids).toStrictEqual(['blocked', 'error', 'done', 'working', 'idle', 'exited', 'unknown']);
});

test('it orders unpinned sessions by urgency, then most recently attached', () => {
  const fleet = [
    buildMockSortableSessionView({ id: 'dead', state: 'exited', lastAttachedAt: 9 }),
    buildMockSortableSessionView({ id: 'busy-stale', state: 'working', lastAttachedAt: 1 }),
    buildMockSortableSessionView({ id: 'busy-fresh', state: 'working', lastAttachedAt: 8 }),
    buildMockSortableSessionView({ id: 'finished', state: 'done', lastAttachedAt: 2 }),
    buildMockSortableSessionView({ id: 'urgent', state: 'blocked', lastAttachedAt: 3 }),
  ];

  const ids = sortSessionViews(fleet).map((session) => session.id);

  expect(ids).toStrictEqual(['urgent', 'finished', 'busy-fresh', 'busy-stale', 'dead']);
});

test('it lists a sub-session directly under its parent', () => {
  const fleet = [
    buildMockSortableSessionView({ id: 'other', state: 'working', lastAttachedAt: 9 }),
    buildMockSortableSessionView({
      id: 'worker',
      parent: 'wrangler',
      state: 'working',
      lastAttachedAt: 8,
    }),
    buildMockSortableSessionView({ id: 'wrangler', state: 'working', lastAttachedAt: 1 }),
  ];

  const ids = sortSessionViews(fleet).map((session) => session.id);

  expect(ids).toStrictEqual(['other', 'wrangler', 'worker']);
});

test('it never moves a parent for the attention of its sub-sessions', () => {
  const fleet = [
    buildMockSortableSessionView({ id: 'other', state: 'done', lastAttachedAt: 9 }),
    buildMockSortableSessionView({
      id: 'worker',
      parent: 'wrangler',
      state: 'blocked',
      lastAttachedAt: 8,
    }),
    buildMockSortableSessionView({ id: 'wrangler', state: 'working', lastAttachedAt: 1 }),
  ];

  const ids = sortSessionViews(fleet).map((session) => session.id);

  expect(ids).toStrictEqual(['other', 'wrangler', 'worker']);
});

test('it orders sub-sessions by urgency among their siblings', () => {
  const fleet = [
    buildMockSortableSessionView({ id: 'wrangler', state: 'working', lastAttachedAt: 1 }),
    buildMockSortableSessionView({
      id: 'idle',
      parent: 'wrangler',
      state: 'working',
      lastAttachedAt: 3,
    }),
    buildMockSortableSessionView({
      id: 'urgent',
      parent: 'wrangler',
      state: 'blocked',
      lastAttachedAt: 2,
    }),
    buildMockSortableSessionView({
      id: 'finished',
      parent: 'wrangler',
      state: 'done',
      lastAttachedAt: 4,
    }),
  ];

  const ids = sortSessionViews(fleet).map((session) => session.id);

  expect(ids).toStrictEqual(['wrangler', 'urgent', 'finished', 'idle']);
});

test('it ranks a sub-session whose parent is not listed as a top-level row', () => {
  const fleet = [
    buildMockSortableSessionView({ id: 'busy', state: 'working', lastAttachedAt: 9 }),
    buildMockSortableSessionView({
      id: 'orphan',
      parent: 'gone',
      state: 'blocked',
      lastAttachedAt: 1,
    }),
  ];

  const ids = sortSessionViews(fleet).map((session) => session.id);

  expect(ids).toStrictEqual(['orphan', 'busy']);
});

test('it keeps a pinned parent and its sub-sessions together at the top', () => {
  const fleet = [
    buildMockSortableSessionView({ id: 'urgent', state: 'blocked', lastAttachedAt: 9 }),
    buildMockSortableSessionView({
      id: 'worker',
      parent: 'wrangler',
      state: 'working',
      lastAttachedAt: 8,
    }),
    buildMockSortableSessionView({
      id: 'wrangler',
      state: 'working',
      pinned: true,
      lastAttachedAt: 1,
    }),
  ];

  const ids = sortSessionViews(fleet).map((session) => session.id);

  expect(ids).toStrictEqual(['wrangler', 'worker', 'urgent']);
});

test.each([
  {
    title: 'a grandchild under its parent, under the root',
    parents: { one: null, two: 'one', three: 'two' },
    expected: ['one', 'two', 'three'],
  },
  {
    title: 'two sessions whose parents point at each other as top-level rows',
    parents: { one: 'two', two: 'one', three: null },
    expected: ['one', 'two', 'three'],
  },
  {
    title: 'a session that is its own parent as a top-level row',
    parents: { one: 'one', two: null, three: null },
    expected: ['one', 'two', 'three'],
  },
  {
    title: 'a child of a session in a loop under that session',
    parents: { one: 'two', two: 'one', three: 'one' },
    expected: ['one', 'three', 'two'],
  },
] as const)('it lists every session once, with $title', (row) => {
  const fleet = Object.entries(row.parents).map(([id, parent], index) =>
    buildMockSortableSessionView({ id, parent, state: 'working', lastAttachedAt: 9 - index }),
  );

  const ids = sortSessionViews(fleet).map((session) => session.id);

  expect(ids).toStrictEqual([...row.expected]);
});
