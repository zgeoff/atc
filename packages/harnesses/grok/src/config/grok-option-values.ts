import type { AgentOptionValues } from '@atc/config';
import { PERMISSION_MODES } from '@atcx/contract';

// Grok's --permission-mode takes Claude's six names.
export const GROK_OPTION_VALUES: AgentOptionValues = {
  permissionModes: PERMISSION_MODES,
  effortLevels: ['low', 'medium', 'high', 'xhigh'],
};
