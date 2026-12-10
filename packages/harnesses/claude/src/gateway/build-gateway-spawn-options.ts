import type { AgentDefaults, SpawnOptionSpecs } from '@atc/plugin-api';
import { findFlagValue } from '@atc/plugin-api';
import { CLAUDE_EFFORT_LEVELS } from '../config/claude-effort-levels';
import { buildClaudeSessionOptions } from '../launch-args/build-claude-session-options';
import { buildClaudeToolsOption } from '../launch-args/build-claude-tools-option';
import { buildPluginDirsOption } from '../plugin/build-plugin-dirs-option';

const GATEWAY_TIERS = ['opus', 'sonnet', 'haiku'];

export function buildGatewaySpawnOptions(
  args: readonly string[],
  models: Readonly<Record<string, string>> | null,
  defaults: AgentDefaults,
): SpawnOptionSpecs {
  const examples = GATEWAY_TIERS.flatMap((tier) => {
    const mapped = models?.[tier];

    return mapped === undefined ? [] : [{ value: tier, resolvesTo: mapped }];
  });

  return {
    model: {
      supported: true,
      values: null,
      examples,
      default: defaults.model ?? findFlagValue(args, ['--model']) ?? models?.['default'] ?? null,
      backendEffect: 'applied',
      note: "A tier alias the gateway's env maps, or a model name the provider accepts, passed as --model.",
    },
    effort: {
      supported: true,
      values: CLAUDE_EFFORT_LEVELS,
      examples: [],
      default: defaults.effort ?? findFlagValue(args, ['--effort']),
      backendEffect: 'unverified',
      note: "Passed as --effort; the gateway's provider may ignore it.",
    },
    pluginDirs: buildPluginDirsOption(),
    tools: buildClaudeToolsOption(args),
    ...buildClaudeSessionOptions(args, defaults),
  };
}
