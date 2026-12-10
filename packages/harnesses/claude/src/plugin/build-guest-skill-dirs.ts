import type { SpawnOptions } from '@atc/plugin-api';
import { SESSION_SKILLS_FOLDER } from '@atc/plugin-api';

// The plugin folder a guest launch passes for the session's skills, which the launch's files copy
// into the session's guest folder; none for a session with no skills.
export function buildGuestSkillDirs(directory: string, opts: SpawnOptions): string[] {
  return (opts.skills ?? []).length === 0 ? [] : [`${directory}/${SESSION_SKILLS_FOLDER}`];
}
