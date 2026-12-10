import type { AgentOptionValues } from '@atc/config';
import { PERMISSION_MODES } from '@atcx/contract';

// Grok's --permission-mode takes Claude's six names. Its --reasoning-effort takes these seven
// levels, and each model honours the ones its menu advertises.
export const GROK_OPTION_VALUES: AgentOptionValues = {
  permissionModes: PERMISSION_MODES,
  effortLevels: ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'],
};
