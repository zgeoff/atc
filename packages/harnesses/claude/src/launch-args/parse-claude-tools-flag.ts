import { findFlagValue } from '@atc/plugin-api';

// The tool inventory an entry's --tools sets, or undefined for Claude's own default. Claude's CLI
// reference reads "default" as its default set and "" as no tools.
export function parseClaudeToolsFlag(claudeArgs: readonly string[]): readonly string[] | undefined {
  const value = findFlagValue(claudeArgs, ['--tools']);

  if (value === null || value.trim() === 'default') {
    return undefined;
  }

  return value.split(/[\s,]+/u).filter((name) => name !== '');
}
