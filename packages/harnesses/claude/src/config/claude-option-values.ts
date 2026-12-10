import type { AgentOptionValues } from '@atc/config';
import { PERMISSION_MODES } from '@atcx/contract';
import { CLAUDE_EFFORT_LEVELS } from './claude-effort-levels';

export const CLAUDE_OPTION_VALUES: AgentOptionValues = {
  permissionModes: PERMISSION_MODES,
  effortLevels: CLAUDE_EFFORT_LEVELS,
};
