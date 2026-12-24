import { expect, test } from 'bun:test';
import { parseClaudeDisallowedToolsFlag } from './parse-claude-disallowed-tools-flag';

test.each<{ label: string; args: readonly string[]; rules: readonly string[] }>([
  { label: 'no deny flag', args: ['--model', 'opus'], rules: [] },
  { label: 'one rule', args: ['--disallowedTools', 'Bash'], rules: ['Bash'] },
  {
    label: 'every value up to the next flag',
    args: ['--disallowedTools', 'Bash(git push:*)', 'Edit', '--model', 'opus'],
    rules: ['Bash(git push:*)', 'Edit'],
  },
  { label: 'the kebab-case flag', args: ['--disallowed-tools', 'WebFetch'], rules: ['WebFetch'] },
  { label: 'an inline value', args: ['--disallowedTools=Bash'], rules: ['Bash'] },
  {
    label: 'every occurrence',
    args: ['--disallowedTools', 'Bash', '--tools', 'default', '--disallowed-tools=Edit'],
    rules: ['Bash', 'Edit'],
  },
  { label: 'a flag with no value', args: ['--disallowedTools', '--model', 'opus'], rules: [] },
])('it reads $label as the denied tools of a headless turn', (row) => {
  expect(parseClaudeDisallowedToolsFlag(row.args)).toStrictEqual(row.rules);
});
