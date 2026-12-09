import { expect, test } from 'bun:test';
import { buildMockTurnUsage } from '@atc/plugin-api/test-utils/build-mock-turn-usage';
import { buildTurnEndEvent } from './build-turn-end-event';

test('it records a result end as done with the result as its detail', () => {
  expect(
    buildTurnEndEvent({
      kind: 'result',
      result: 'all green',
      output: null,
      usage: buildMockTurnUsage(),
    }),
  ).toStrictEqual({ kind: 'done', detail: 'all green' });
});

test('it records a failed end as an error that names its reason', () => {
  expect(
    buildTurnEndEvent({
      kind: 'failed',
      reason: 'usage_limit',
      detail: "You've hit your weekly limit",
      usage: null,
    }),
  ).toStrictEqual({
    kind: 'error',
    message: "headless turn usage_limit: You've hit your weekly limit",
    detail: "headless turn usage_limit: You've hit your weekly limit",
  });
});

test('it records a terminal end as done', () => {
  expect(buildTurnEndEvent({ kind: 'done' })).toStrictEqual({
    kind: 'done',
    detail: 'headless turn done',
  });
});
