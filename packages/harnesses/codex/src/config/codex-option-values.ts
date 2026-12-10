import type { AgentOptionValues } from '@atc/config';

// Codex has no mode that only asks, plans or edits; its reasoning effort levels depend on the
// model, with no closed list.
export const CODEX_OPTION_VALUES: AgentOptionValues = {
  permissionModes: ['default', 'bypassPermissions'],
  effortLevels: null,
};
