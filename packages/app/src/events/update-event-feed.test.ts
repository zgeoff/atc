import { expect, test } from 'bun:test';
import { buildEventLineState } from './build-event-line-state';
import { updateEventFeed } from './update-event-feed';

function setupTest() {
  const state = buildEventLineState();

  return {
    run: (line: string) =>
      updateEventFeed(line, state, new Date(2026, 0, 5, 9, 5, 3), { color: false }),
  };
}

test('it formats a JSON line and remembers the session name', () => {
  const ctx = setupTest();

  ctx.run(
    '{"ev":"SessionAdded","session":{"id":"s-fjord","name":"fjord-run","state":"working","lastMsg":"Testing"}}',
  );

  expect(ctx.run('{"ev":"SessionAttached","sessionID":"s-fjord"}')).toBe(
    '09:05:03 attached   fjord-run',
  );
});

test('it returns a line that is not valid JSON unchanged', () => {
  const ctx = setupTest();

  expect(ctx.run('not json at all')).toBe('not json at all');
  expect(ctx.run('42')).toBe('42');
});

test('it returns undefined for a hidden event', () => {
  const ctx = setupTest();

  expect(
    ctx.run('{"ev":"SessionOutput","sessionID":"s-fjord","seq":1,"data":"x"}'),
  ).toBeUndefined();
});
