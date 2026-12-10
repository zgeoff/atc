import type { SpawnOverrides } from '@atc/plugin-api';

// The options a session keeps for life, which its every launch and turn runs under.
export const SESSION_OPTION_KEYS = [
  'model',
  'effort',
  'pluginDirs',
  'tools',
  'skills',
  'permissionMode',
] as const satisfies readonly (keyof SpawnOverrides)[];
