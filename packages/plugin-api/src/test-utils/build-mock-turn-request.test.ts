import { expect, test } from 'bun:test';
import { toSessionID } from '@atcx/contract';
import { buildMockTurnRequest } from './build-mock-turn-request';

test('it builds a first turn with no previous failure', () => {
  expect(buildMockTurnRequest()).toStrictEqual({
    session: toSessionID('s_turn'),
    turn: 1,
    turnToken: 'turn-token',
    previousFailure: null,
    bridgeSocket: '/nonexistent/reporter.sock',
    cwd: '/nonexistent/work',
    directory: '/nonexistent/session',
    prompt: 'Fix the failing parser test.',
  });
});

test('it applies overrides on top of the defaults', () => {
  expect(buildMockTurnRequest({ turn: 4, previousFailure: 'stopped' })).toStrictEqual({
    session: toSessionID('s_turn'),
    turn: 4,
    turnToken: 'turn-token',
    previousFailure: 'stopped',
    bridgeSocket: '/nonexistent/reporter.sock',
    cwd: '/nonexistent/work',
    directory: '/nonexistent/session',
    prompt: 'Fix the failing parser test.',
  });
});
