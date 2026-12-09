import { expect, test } from 'bun:test';
import { parseClaudeToolsFlag } from './parse-claude-tools-flag';

test.each<{ label: string; args: readonly string[]; tools: readonly string[] | undefined }>([
  { label: 'no --tools', args: ['--model', 'opus'], tools: undefined },
  { label: '--tools default', args: ['--tools', 'default'], tools: undefined },
  { label: 'one tool', args: ['--tools', 'Read'], tools: ['Read'] },
  {
    label: 'tools joined by commas',
    args: ['--tools', 'Read,Edit, Bash'],
    tools: ['Read', 'Edit', 'Bash'],
  },
  { label: 'an inline value', args: ['--tools=Read,Grep'], tools: ['Read', 'Grep'] },
  { label: 'an empty value', args: ['--tools', ''], tools: [] },
])('it reads $label as the tools of a headless turn', (row) => {
  expect(parseClaudeToolsFlag(row.args)).toStrictEqual(row.tools);
});
