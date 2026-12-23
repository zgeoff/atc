import type { GrantedSpawn } from './find-granted-spawn-refusal';

// The daemon copies a skill folder and a path workspace from its own host. A grant for a target on
// another machine reaches nothing on that host but the target's `skillsRoots`, while an agent on
// the daemon's own machine reads the host's files already.
export function findHostPathSpawnRefusal(
  spawn: Pick<GrantedSpawn, 'remote' | 'hasSkillsOutsideRoots' | 'hasPathWorkspace'>,
): string | null {
  if (!spawn.remote) {
    return null;
  }

  if (spawn.hasSkillsOutsideRoots) {
    return "a remote client's spawn on a target on another machine takes only skills inside that target's skillsRoots, since the daemon reads them from its own host; add their folder to skillsRoots in the daemon's config and restart the daemon, or set the skills on the agent there";
  }

  if (spawn.hasPathWorkspace) {
    return "a remote client's spawn on a target on another machine takes no path workspace, which the daemon copies from its own host; use a git workspace, or spawn on a target on the daemon's machine";
  }

  return null;
}
