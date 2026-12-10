import { expect, test } from 'bun:test';
import { buildRecordedCodexStream } from './build-recorded-codex-stream';

test.each(['result', 'resumed', 'command'] as const)(
  'it builds a %s stream that opens with thread.started and closes with turn.completed',
  (stream) => {
    const lines = buildRecordedCodexStream(stream).map((line): unknown => JSON.parse(line));

    expect([lines.at(0), lines.at(-1)]).toMatchObject([
      { type: 'thread.started' },
      { type: 'turn.completed' },
    ]);
  },
);

test.each(['failed', 'usage_limit'] as const)(
  'it builds a %s stream that closes with turn.failed',
  (stream) => {
    const lines = buildRecordedCodexStream(stream).map((line): unknown => JSON.parse(line));

    expect(lines.at(-1)).toMatchObject({ type: 'turn.failed' });
  },
);

test('it builds a no_result stream with no turn end', () => {
  const lines = buildRecordedCodexStream('no_result').map((line): unknown => JSON.parse(line));

  expect(lines).not.toContainEqual(
    expect.objectContaining({ type: expect.stringMatching(/^turn\.(?:completed|failed)$/u) }),
  );
});
