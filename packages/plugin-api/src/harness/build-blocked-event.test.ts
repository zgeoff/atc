import { expect, test } from 'bun:test';
import { buildBlockedEvent } from './build-blocked-event';

test('it holds what the agent asks as the message and the detail', () => {
  expect(buildBlockedEvent({ kind: 'heartbeat' }, 'allow Bash?')).toStrictEqual({
    kind: 'blocked',
    message: 'allow Bash?',
    detail: 'allow Bash?',
  });
});

test('it bounds the detail and keeps the whole message', () => {
  const event = buildBlockedEvent({ kind: 'heartbeat' }, 'x'.repeat(700));

  expect(event.message).toBe('x'.repeat(700));
  expect(event.detail).toHaveLength(600);
});

test('it leaves out the message of an empty notice', () => {
  expect(buildBlockedEvent({ kind: 'heartbeat' }, '')).toStrictEqual({ kind: 'blocked' });
});

test('it leaves out the message of a line with none', () => {
  expect(buildBlockedEvent({ kind: 'heartbeat' }, undefined)).toStrictEqual({
    kind: 'blocked',
  });
});
