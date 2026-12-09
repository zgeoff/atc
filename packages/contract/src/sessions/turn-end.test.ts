import { expect, test } from 'bun:test';
import { TURN_END_SCHEMA } from './turn-end';
import type { TurnEnd } from './turn-end';

test('it parses a result end with usage split by model', () => {
  const end: TurnEnd = {
    kind: 'result',
    result: 'Fixed the parser.',
    output: { fixed: true },
    usage: {
      inputTokens: 120,
      outputTokens: 30,
      cacheReadTokens: 900,
      cacheWriteTokens: 40,
      costUsd: 0.02,
      turns: 3,
      durationMs: 4100,
      models: {
        'model-a': {
          inputTokens: 120,
          outputTokens: 30,
          cacheReadTokens: 900,
          cacheWriteTokens: 40,
          costUsd: 0.02,
          turns: null,
          durationMs: 4100,
          models: {},
        },
      },
    },
  };

  expect(TURN_END_SCHEMA.parse(end)).toStrictEqual(end);
});

test('it parses a failed end with no usage', () => {
  const end: TurnEnd = {
    kind: 'failed',
    reason: 'stopped',
    detail: 'stopped by the owner',
    usage: null,
  };

  expect(TURN_END_SCHEMA.parse(end)).toStrictEqual(end);
});

test('it rejects a failed end with a reason outside the failure list', () => {
  expect(() =>
    TURN_END_SCHEMA.parse({ kind: 'failed', reason: 'crashed', detail: 'gone', usage: null }),
  ).toThrow();
});
