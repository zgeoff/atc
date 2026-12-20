import { expect, test } from 'bun:test';
import { collectNamedSessions } from './collect-named-sessions.ts';

test('it keeps only the sessions with the name, live or exited', () => {
  const sessions = [
    { id: 'id-1', name: 'wv-plum', alive: true, mode: 'pty', state: 'blocked' },
    { id: 'id-2', name: 'wv-fig', alive: true, mode: 'pty', state: 'blocked' },
    { id: 'id-3', name: 'wv-plum', alive: false, mode: 'pty', state: 'exited' },
  ];

  expect(collectNamedSessions(sessions, 'wv-plum')).toStrictEqual([
    { id: 'id-1', alive: true, open: true },
    { id: 'id-3', alive: false, open: false },
  ]);
});

test('it reads a headless session between turns as open though no process runs', () => {
  const sessions = [{ id: 'id-1', name: 'wv-plum', alive: false, mode: 'headless', state: 'done' }];

  expect(collectNamedSessions(sessions, 'wv-plum')).toStrictEqual([
    { id: 'id-1', alive: false, open: true },
  ]);
});

test('it returns none for a name no session has', () => {
  expect(
    collectNamedSessions(
      [{ id: 'id-1', name: 'wv-fig', alive: true, mode: 'pty', state: 'done' }],
      'wv-plum',
    ),
  ).toStrictEqual([]);
});
