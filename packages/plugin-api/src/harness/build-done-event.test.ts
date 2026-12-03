import { expect, test } from 'bun:test';
import { toAgentSessionID } from '@atcx/contract';
import { buildDoneEvent } from './build-done-event';

test('it holds the last message as the result and the detail', () => {
  expect(
    buildDoneEvent({ kind: 'heartbeat', agentSessionID: toAgentSessionID('c-1') }, 'done'),
  ).toStrictEqual({
    kind: 'done',
    agentSessionID: toAgentSessionID('c-1'),
    detail: 'done',
    result: 'done',
  });
});

test('it bounds the detail and keeps the whole result', () => {
  const event = buildDoneEvent({ kind: 'heartbeat' }, 'x'.repeat(700));

  expect(event.result).toBe('x'.repeat(700));
  expect(event.detail).toHaveLength(600);
});

test('it leaves out the result of an empty last message', () => {
  expect(buildDoneEvent({ kind: 'heartbeat' }, '')).toStrictEqual({ kind: 'done' });
});

test('it leaves out the result of a line with no last message', () => {
  expect(buildDoneEvent({ kind: 'heartbeat' }, undefined)).toStrictEqual({
    kind: 'done',
  });
});
