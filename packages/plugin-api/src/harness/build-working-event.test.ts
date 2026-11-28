import { expect, test } from 'bun:test';
import { buildWorkingEvent } from './build-working-event';

test('it previews the prompt on top of the base event', () => {
  expect(
    buildWorkingEvent({ kind: 'heartbeat', nameSource: '/t.jsonl' }, 'fix the build'),
  ).toStrictEqual({
    kind: 'working',
    nameSource: '/t.jsonl',
    message: 'fix the build',
    detail: 'fix the build',
  });
});

test("it previews only the prompt's first eighty characters", () => {
  const event = buildWorkingEvent({ kind: 'heartbeat' }, 'x'.repeat(200));

  expect(event.message).toBe('x'.repeat(80));
});

test('it leaves out the preview of an empty prompt', () => {
  expect(buildWorkingEvent({ kind: 'heartbeat' }, '')).toStrictEqual({
    kind: 'working',
  });
});

test('it leaves out the preview of a line with no prompt', () => {
  expect(buildWorkingEvent({ kind: 'heartbeat' }, undefined)).toStrictEqual({
    kind: 'working',
  });
});
