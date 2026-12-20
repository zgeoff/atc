import { expect, test } from 'bun:test';
import { buildMockTurnRequest } from './build-mock-turn-request';

test('it builds a first turn from the defaults', () => {
  expect(buildMockTurnRequest()).toStrictEqual({
    cwd: '/nonexistent/work',
    directory: '/nonexistent/session',
    prompt: 'Fix the failing parser test.',
  });
});

test('it applies overrides on top of the defaults', () => {
  expect(buildMockTurnRequest({ prompt: 'Run the tests.', atcMCP: true })).toStrictEqual({
    cwd: '/nonexistent/work',
    directory: '/nonexistent/session',
    prompt: 'Run the tests.',
    atcMCP: true,
  });
});
