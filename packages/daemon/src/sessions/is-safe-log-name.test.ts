import { expect, test } from 'bun:test';
import { isSafeLogName } from './is-safe-log-name';

test.each([
  ['a plain file', 'c7a1.jsonl'],
  ['a file in a folder', 'subagents/agent-a1.jsonl'],
  ['a folder that starts with a dash', '-srv-work/c7a1.jsonl'],
])('it accepts %s', (_label, name) => {
  expect(isSafeLogName(name)).toBe(true);
});

test.each([
  ['an absolute name', '/etc/passwd'],
  ['a name that climbs out', 'subagents/../auth.json'],
  ['a dot segment', './auth.json'],
  ['a hidden file', 'tool-results/.secret'],
  ['an empty part', 'subagents//agent.jsonl'],
  ['a name with a space', 'tool results/out.txt'],
  ['a name with a newline', 'out\nsubagents/a.jsonl'],
  ['a name with a backslash', String.raw`subagents\a.jsonl`],
  ['a name over 200 characters', `${'a'.repeat(201)}.jsonl`],
  ['a name seven parts deep', 'a/b/c/d/e/f/g'],
])('it refuses %s', (_label, name) => {
  expect(isSafeLogName(name)).toBe(false);
});
