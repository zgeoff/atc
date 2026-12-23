import type { GrantedSpawn } from './find-granted-spawn-refusal';

// The daemon copies a skill folder and a path workspace from its own host. A grant for a target on
// another machine reaches nothing on that host, while an agent on the daemon's own machine reads
// the host's files already.
export function findHostPathSpawnRefusal(
  spawn: Pick<GrantedSpawn, 'remote' | 'hasSkills' | 'hasPathWorkspace'>,
): string | null {
  if (!spawn.remote) {
    return null;
  }

  if (spawn.hasSkills) {
    return "a remote client's spawn on a target on another machine takes no skills, which the daemon reads from its own host; set them on the agent in the daemon's config, or spawn on a target on the daemon's machine";
  }

  if (spawn.hasPathWorkspace) {
    return "a remote client's spawn on a target on another machine takes no path workspace, which the daemon copies from its own host; use a git workspace, or spawn on a target on the daemon's machine";
  }

  return null;
}
