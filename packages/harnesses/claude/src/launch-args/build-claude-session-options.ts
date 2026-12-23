import type { AgentDefaults, SpawnOptionSpecs } from '@atc/plugin-api';
import { findFlagValue } from '@atc/plugin-api';
import { CLAUDE_OPTION_VALUES } from '../config/claude-option-values';

// The skills and permission mode options, which an agent entry and a gateway share.
export function buildClaudeSessionOptions(
  claudeArgs: readonly string[],
  defaults: AgentDefaults,
): Required<Pick<SpawnOptionSpecs, 'skills' | 'permissionMode'>> {
  return {
    skills: {
      supported: true,
      values: null,
      examples: [],
      default: null,
      backendEffect: 'applied',
      note: "Skill folders on the daemon's machine, each holding a SKILL.md. A path that ends in /* names every skill in that folder. atc copies them into a plugin folder of the session's own, after the agent's own skills, and passes it as --plugin-dir.",
    },
    permissionMode: {
      supported: true,
      values: CLAUDE_OPTION_VALUES.permissionModes,
      examples: [],
      default: defaults.permissionMode ?? findFlagValue(claudeArgs, ['--permission-mode']),
      backendEffect: 'applied',
      note: "Passed as --permission-mode, in place of any in the agent's args.",
    },
  };
}
