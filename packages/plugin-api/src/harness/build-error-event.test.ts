import { expect, test } from 'bun:test';
import { buildErrorEvent } from './build-error-event';

test('it holds the failure as the message and the detail', () => {
  expect(buildErrorEvent({ kind: 'heartbeat' }, 'rate limited')).toStrictEqual({
    kind: 'error',
    message: 'rate limited',
    detail: 'rate limited',
  });
});

test('it bounds the detail and keeps the whole message', () => {
  const event = buildErrorEvent({ kind: 'heartbeat' }, 'x'.repeat(700));

  expect(event.message).toBe('x'.repeat(700));
  expect(event.detail).toHaveLength(600);
});

test('it leaves out the message of a failure with no text', () => {
  expect(buildErrorEvent({ kind: 'heartbeat' }, '')).toStrictEqual({ kind: 'error' });
});
