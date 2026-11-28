import { expect, test } from 'bun:test';
import { countSessionStates } from './count-session-states';

test('it counts each state, with zero for a state no session holds', () => {
  expect(
    countSessionStates([
      { state: 'working' },
      { state: 'working' },
      { state: 'blocked' },
      { state: 'error' },
      { state: 'idle' },
      { state: 'unknown' },
    ]),
  ).toStrictEqual({
    idle: 1,
    working: 2,
    blocked: 1,
    done: 0,
    error: 1,
    exited: 0,
    unknown: 1,
  });
});
