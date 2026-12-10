import type { AgentDefaults, SpawnOptionSpecs } from '@atc/plugin-api';
import { findFlagValue } from '@atc/plugin-api';
import { CLAUDE_OPTION_VALUES } from '../config/claude-option-values';
import { buildPluginDirsOption } from '../plugin/build-plugin-dirs-option';
import { buildClaudeSessionOptions } from './build-claude-session-options';
import { buildClaudeToolsOption } from './build-claude-tools-option';

const CLAUDE_MODEL_ALIASES = [
  'best',
  'fable',
  'opus',
  'sonnet',
  'haiku',
  'opus[1m]',
  'sonnet[1m]',
  'opusplan',
];

export function buildClaudeSpawnOptions(
  claudeArgs: readonly string[],
  defaults: AgentDefaults,
): SpawnOptionSpecs {
  return {
    model: {
      supported: true,
      values: null,
      examples: CLAUDE_MODEL_ALIASES.map((value) => ({ value, resolvesTo: null })),
      default: defaults.model ?? findFlagValue(claudeArgs, ['--model']),
      backendEffect: 'applied',
      note: 'An alias or a full model name, passed as --model.',
    },
    effort: {
      supported: true,
      values: CLAUDE_OPTION_VALUES.effortLevels,
      examples: [],
      default: defaults.effort ?? findFlagValue(claudeArgs, ['--effort']),
      backendEffect: 'applied',
      note: 'Passed as --effort. Which levels a session honours depends on its model.',
    },
    pluginDirs: buildPluginDirsOption(),
    tools: buildClaudeToolsOption(claudeArgs),
    ...buildClaudeSessionOptions(claudeArgs, defaults),
  };
}
