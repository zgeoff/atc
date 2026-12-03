import { expect, test } from 'bun:test';
import { buildMockMirrorSession } from '../test-utils/build-mock-mirror-session';
import { buildFleetRecords } from './build-fleet-records';
import { hashSessionID } from './hash-session-id';

test.each([
  { name: 'no session', states: [], state: 'idle', message: '0 sessions idle' },
  { name: 'an idle session', states: ['idle'], state: 'idle', message: '1 session idle' },
  { name: 'a done one', states: ['idle', 'done'], state: 'done', message: '1 session done' },
  {
    name: 'a working one',
    states: ['done', 'working', 'working'],
    state: 'working',
    message: '2 sessions working',
  },
  {
    name: 'a failed one',
    states: ['working', 'error'],
    state: 'error',
    message: '1 session failed',
  },
  {
    name: 'a blocked one',
    states: ['error', 'blocked', 'blocked', 'working'],
    state: 'blocked',
    message: '2 sessions need you',
  },
  { name: 'one blocked', states: ['blocked'], state: 'blocked', message: '1 session needs you' },
] as const)('it shows $state at the root for $name', (row) => {
  const sessions = row.states.map((state, index) =>
    buildMockMirrorSession({ id: `s${index}`, state }),
  );

  expect(buildFleetRecords(sessions)[0]).toStrictEqual({
    id: '',
    state: row.state,
    kind: null,
    progress: null,
    title: null,
    message: row.message,
  });
});

test('it adds a record for a session with its name, message, wait kind and progress', () => {
  const session = buildMockMirrorSession({
    id: 'a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8',
    name: 'build',
    state: 'blocked',
    kind: 'permission',
    progress: 40,
    lastMsg: 'approve Bash',
  });

  expect(buildFleetRecords([session]).slice(1)).toStrictEqual([
    {
      id: hashSessionID(session.id),
      state: 'blocked',
      kind: 'permission',
      progress: 40,
      title: 'build',
      message: 'approve Bash',
    },
  ]);
});

test('it drops a wait kind and progress that the state does not carry', () => {
  const session = buildMockMirrorSession({ state: 'done', kind: 'auth', progress: 10 });

  expect(buildFleetRecords([session])[1]).toMatchObject({
    state: 'done',
    kind: null,
    progress: null,
  });
});

test('it adds no record for an exited session', () => {
  const session = buildMockMirrorSession({ state: 'exited' });

  expect(buildFleetRecords([session])).toHaveLength(1);
});

test("it nests a session's own records under its record", () => {
  const session = buildMockMirrorSession({
    id: 'abc',
    state: 'working',
    statusRecords: [
      { id: 'tests', state: 'working', kind: null, progress: 5, title: 'Tests', message: null },
    ],
  });

  const hash = hashSessionID('abc');

  expect(buildFleetRecords([session]).map((record) => record.id)).toStrictEqual([
    '',
    hash,
    `${hash}/tests`,
  ]);
});

test('it drops a nested record that would pass 8 segments or 128 bytes', () => {
  const session = buildMockMirrorSession({
    id: 'abc',
    state: 'working',
    statusRecords: [
      'a/b/c/d/e/f/g',
      'a/b/c/d/e/f/g/h',
      `${'x'.repeat(32)}/${'y'.repeat(32)}/${'z'.repeat(32)}/${'w'.repeat(20)}`,
      'ok',
    ].map((id) => ({ id, state: 'idle', kind: null, progress: null, title: null, message: null })),
  });

  const hash = hashSessionID('abc');

  expect(buildFleetRecords([session]).map((record) => record.id)).toStrictEqual([
    '',
    hash,
    `${hash}/a/b/c/d/e/f/g`,
    `${hash}/ok`,
  ]);
});

test('it replaces a control character in a name with a space and cuts a long message', () => {
  const session = buildMockMirrorSession({
    name: 'two\nlines‮here',
    lastMsg: 'é'.repeat(600),
  });

  const [, record] = buildFleetRecords([session]);

  expect([record?.title, record?.message?.length]).toStrictEqual(['two lineshere', 256]);
});
