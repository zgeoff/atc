import type { SpawnOptionSpecs } from '@atc/plugin-api';
import { findFlagValue } from '@atc/plugin-api';
import { buildPluginDirsOption } from '../plugin/build-plugin-dirs-option';
import { buildClaudeToolsOption } from './build-claude-tools-option';
import { CLAUDE_EFFORT_LEVELS } from './claude-effort-levels';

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

export function buildClaudeSpawnOptions(claudeArgs: readonly string[]): SpawnOptionSpecs {
  return {
    model: {
      supported: true,
      values: null,
      examples: CLAUDE_MODEL_ALIASES.map((value) => ({ value, resolvesTo: null })),
      default: findFlagValue(claudeArgs, ['--model']),
      backendEffect: 'applied',
      note: 'An alias or a full model name, passed as --model.',
    },
    effort: {
      supported: true,
      values: CLAUDE_EFFORT_LEVELS,
      examples: [],
      default: findFlagValue(claudeArgs, ['--effort']),
      backendEffect: 'applied',
      note: 'Passed as --effort. Which levels a session honours depends on its model.',
    },
    pluginDirs: buildPluginDirsOption(),
    tools: buildClaudeToolsOption(claudeArgs),
  };
}
