import { expect, test } from 'bun:test';
import { buildStubClock } from '@atc/core/test-utils/build-stub-clock';
import { buildMockSessionDescriptor } from '@atc/protocol/test-utils/build-mock-session-descriptor';
import { toSessionID } from '@atcx/contract';
import { buildMockMirrorSession } from '../test-utils/build-mock-mirror-session';
import { buildStubRequestClient } from '../test-utils/build-stub-request-client';
import { createFleetMirror } from './create-fleet-mirror';

test('it holds two rows for one session id on two daemons, and finds each by its key', () => {
  const mirror = createFleetMirror(null);

  mirror.upsert(buildMockMirrorSession({ daemon: null, id: 's-1', name: 'on the laptop' }));
  mirror.upsert(buildMockMirrorSession({ daemon: 'box', id: 's-1', name: 'on the box' }));

  expect([
    mirror.sessions.length,
    mirror.find({ daemon: null, id: 's-1' })?.name,
    mirror.find({ daemon: 'box', id: 's-1' })?.name,
    mirror.find({ daemon: 'lab', id: 's-1' }),
  ]).toStrictEqual([2, 'on the laptop', 'on the box', undefined]);
});

test('it updates only the row of the daemon an upsert names', () => {
  const mirror = createFleetMirror(null);

  mirror.upsert(buildMockMirrorSession({ daemon: null, id: 's-1', state: 'working' }));
  mirror.upsert(buildMockMirrorSession({ daemon: 'box', id: 's-1', state: 'working' }));
  mirror.upsert(buildMockMirrorSession({ daemon: 'box', id: 's-1', state: 'blocked' }));

  expect([
    mirror.find({ daemon: null, id: 's-1' })?.state,
    mirror.find({ daemon: 'box', id: 's-1' })?.state,
  ]).toStrictEqual(['working', 'blocked']);
});

test("it replaces one daemon's rows on a refresh and leaves the other daemon's rows", async () => {
  const mirror = createFleetMirror(null);

  mirror.upsert(buildMockMirrorSession({ daemon: null, id: 's-local' }));
  mirror.upsert(buildMockMirrorSession({ daemon: 'box', id: 's-old' }));

  const descriptor = buildMockSessionDescriptor({ id: toSessionID('s-new') });

  await mirror.refresh(
    'box',
    buildStubRequestClient({ 'session.list': { sessions: [descriptor] } }),
  );

  expect(mirror.sessions.map((session) => [session.daemon, session.id])).toStrictEqual([
    [null, 's-local'],
    ['box', 's-new'],
  ]);
});

test('it deletes the done time of each session a refreshed daemon no longer holds', async () => {
  const mirror = createFleetMirror(null);

  mirror.upsert(buildMockMirrorSession({ daemon: 'box', id: 's-1' }));
  mirror.upsert(buildMockMirrorSession({ daemon: 'box', id: 's-2' }));
  mirror.upsert(buildMockMirrorSession({ daemon: null, id: 's-1' }));
  mirror.doneAt.set({ daemon: 'box', id: 's-1' }, 100);
  mirror.doneAt.set({ daemon: 'box', id: 's-2' }, 200);
  mirror.doneAt.set({ daemon: null, id: 's-1' }, 300);

  const descriptor = buildMockSessionDescriptor({ id: toSessionID('s-2') });

  await mirror.refresh(
    'box',
    buildStubRequestClient({ 'session.list': { sessions: [descriptor] } }),
  );

  expect([
    mirror.doneAt.get({ daemon: 'box', id: 's-1' }),
    mirror.doneAt.get({ daemon: 'box', id: 's-2' }),
    mirror.doneAt.get({ daemon: null, id: 's-1' }),
  ]).toStrictEqual([undefined, 200, 300]);
});

test('it holds the stored fleet of the primary daemon only', async () => {
  const mirror = createFleetMirror(null);

  const remote = buildStubRequestClient({
    'session.list': { sessions: [] },
    'fleet.list': { fleet: [{ sessionID: 'far', name: 'far' }] },
  });

  await mirror.refresh('box', remote);

  const local = buildStubRequestClient({
    'session.list': { sessions: [] },
    'fleet.list': {
      fleet: [
        { sessionID: 's-1', name: 'kept' },
        { sessionID: 's-2', name: 'killed', exited: true },
      ],
    },
  });

  await mirror.refresh(null, local);

  expect({ fleet: mirror.fleet, remoteAsked: remote.asked }).toStrictEqual({
    fleet: [
      { sessionID: 's-1', exited: false },
      { sessionID: 's-2', exited: true },
    ],
    remoteAsked: ['session.list'],
  });
});

test('it holds no fleet when the primary daemon refuses fleet.list', async () => {
  const mirror = createFleetMirror(null);

  await mirror.refreshFleet(
    buildStubRequestClient({ 'fleet.list': { fleet: [{ sessionID: 's-1', name: 'kept' }] } }),
  );

  await mirror.refreshFleet(buildStubRequestClient({}, new Error('the connection dropped')));

  expect(mirror.fleet).toStrictEqual([]);
});

test('it keeps the rows of a daemon whose list request fails', async () => {
  const mirror = createFleetMirror(null);

  mirror.upsert(buildMockMirrorSession({ daemon: 'box', id: 's-1' }));

  const refusing = buildStubRequestClient({}, new Error('the connection dropped'));

  await expect(mirror.refresh('box', refusing)).rejects.toThrow('the connection dropped');

  expect(mirror.find({ daemon: 'box', id: 's-1' })).toBeDefined();
});

test('it sets the state time when an upsert moves a session to another state', () => {
  const clock = buildStubClock(1000);
  const mirror = createFleetMirror(null, clock);

  mirror.upsert(buildMockMirrorSession({ id: 's-1', state: 'working' }));
  clock.advance(500);
  mirror.upsert(buildMockMirrorSession({ id: 's-1', state: 'done' }));

  expect(mirror.find({ daemon: null, id: 's-1' })?.stateSince).toBe(1500);
});

test('it keeps the state time when an upsert leaves the state as it was', () => {
  const clock = buildStubClock(1000);
  const mirror = createFleetMirror(null, clock);

  mirror.upsert(buildMockMirrorSession({ id: 's-1', state: 'done', stateSince: 700 }));
  clock.advance(500);
  mirror.upsert(buildMockMirrorSession({ id: 's-1', state: 'done', lastMsg: 'again' }));

  expect(mirror.find({ daemon: null, id: 's-1' })?.stateSince).toBe(700);
});

test.each([
  { title: 'keeps the time of a session in the state it was in', listed: 'done', expected: 700 },
  { title: 'starts the time of a session in a new state', listed: 'exited', expected: 2000 },
])('#refresh $title', async (row) => {
  const clock = buildStubClock(2000);
  const mirror = createFleetMirror(null, clock);

  mirror.upsert(buildMockMirrorSession({ id: 's-1', state: 'done', stateSince: 700 }));

  const descriptor = buildMockSessionDescriptor({ id: toSessionID('s-1'), state: row.listed });

  await mirror.refresh(
    null,
    buildStubRequestClient({ 'session.list': { sessions: [descriptor] } }),
  );

  expect(mirror.find({ daemon: null, id: 's-1' })?.stateSince).toBe(row.expected);
});

test('#refresh leaves the state time null for a session the TUI had not seen', async () => {
  const mirror = createFleetMirror(null, buildStubClock(2000));
  const descriptor = buildMockSessionDescriptor({ id: toSessionID('s-9') });

  await mirror.refresh(
    null,
    buildStubRequestClient({ 'session.list': { sessions: [descriptor] } }),
  );

  expect(mirror.find({ daemon: null, id: 's-9' })?.stateSince).toBeNull();
});
