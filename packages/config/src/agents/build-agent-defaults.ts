import type { AgentDefaults } from '@atc/plugin-api';
import { normalizePluginDir } from '@atc/plugin-api';
import type { AgentEntry } from './agent-entry';

// The entry's skills, model, effort and permission mode, with each skill folder's ~/ expanded
// against the daemon's home.
export function buildAgentDefaults(
  entry: Pick<AgentEntry, 'skills' | 'model' | 'effort' | 'permissionMode'>,
  homeDir: string,
): AgentDefaults {
  return {
    ...(entry.model === undefined ? {} : { model: entry.model }),
    ...(entry.effort === undefined ? {} : { effort: entry.effort }),
    ...(entry.permissionMode === undefined ? {} : { permissionMode: entry.permissionMode }),
    ...(entry.skills === undefined
      ? {}
      : { skills: entry.skills.map((skill) => normalizePluginDir(skill, homeDir)) }),
  };
}
