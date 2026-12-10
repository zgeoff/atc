import { expect, test } from 'bun:test';
import { buildRecordedClaudeStream } from './build-recorded-claude-stream';

test.each(['result', 'resumed', 'max_turns', 'usage_limit'] as const)(
  'it builds a %s stream that opens with the init line and closes with a result line',
  (stream) => {
    const lines = buildRecordedClaudeStream(stream).map((line): unknown => JSON.parse(line));

    expect([lines.at(0), lines.at(-1)]).toMatchObject([
      { type: 'system', subtype: 'init' },
      { type: 'result' },
    ]);
  },
);

test('it builds a no_result stream with no result line', () => {
  const lines = buildRecordedClaudeStream('no_result').map((line): unknown => JSON.parse(line));

  expect(lines).not.toContainEqual(expect.objectContaining({ type: 'result' }));
});
