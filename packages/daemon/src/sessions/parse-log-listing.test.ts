import { expect, test } from 'bun:test';
import { parseLogListing } from './parse-log-listing';

test('it reads the size and the name of each listed file', () => {
  const listing = '  120 ./subagents/agent-a1.jsonl\n 4096 ./tool-results/out-1.txt\n';

  expect(parseLogListing(listing)).toStrictEqual([
    { name: 'subagents/agent-a1.jsonl', size: 120 },
    { name: 'tool-results/out-1.txt', size: 4096 },
  ]);
});

test('it leaves out the total line that wc prints for many files', () => {
  expect(parseLogListing('  10 ./a.jsonl\n  20 ./b.jsonl\n  30 total\n')).toStrictEqual([
    { name: 'a.jsonl', size: 10 },
    { name: 'b.jsonl', size: 20 },
  ]);
});

test.each([
  ['a name that climbs out', '  10 ./../auth.json\n'],
  ['a hidden file', '  10 ./.credentials.json\n'],
  ['a name with a space', '  10 ./out put.txt\n'],
])('it leaves out %s', (_label, listing) => {
  expect(parseLogListing(listing)).toStrictEqual([]);
});

test('it leaves out the piece of a split name that is not a safe name', () => {
  expect(parseLogListing('  10 ./a\n  10 b c.jsonl\n')).toStrictEqual([{ name: 'a', size: 10 }]);
});
