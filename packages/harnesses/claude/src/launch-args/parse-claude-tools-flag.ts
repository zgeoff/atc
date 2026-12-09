import { findFlagValue } from '@atc/plugin-api';

// The tool inventory an entry's --tools sets, or undefined for Claude's own default. Claude reads
// "default" as every built-in tool and "" as none.
export function parseClaudeToolsFlag(claudeArgs: readonly string[]): readonly string[] | undefined {
  const value = findFlagValue(claudeArgs, ['--tools']);

  if (value === null || value.trim() === 'default') {
    return undefined;
  }

  return value.split(/[\s,]+/u).filter((name) => name !== '');
}
