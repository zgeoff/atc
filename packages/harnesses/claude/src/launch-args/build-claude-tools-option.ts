import { findFlagValue } from '@atc/plugin-api';
import type { SpawnOptionSpec } from '@atcx/contract';

export function buildClaudeToolsOption(claudeArgs: readonly string[]): SpawnOptionSpec {
  return {
    supported: true,
    values: null,
    examples: ['Read', 'Edit', 'Bash'].map((value) => ({ value, resolvesTo: null })),
    default: findFlagValue(claudeArgs, ['--tools']),
    backendEffect: 'applied',
    note: "Claude's built-in tool names, the whole inventory, passed as --tools in a terminal and as the SDK's tools in a headless turn.",
  };
}
