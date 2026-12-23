import type { AgentSessionID, GrantScope, SessionID } from '@atcx/contract';

export interface GrantedSpawnRequest {
  readonly atcAccess: readonly GrantScope[];
  readonly resume: boolean | AgentSessionID;
  readonly hasWorkspace: boolean;
  readonly hasSkills: boolean;
  readonly hasPullRequests: boolean;
}

export interface GrantedSpawn extends GrantedSpawnRequest {
  // Whether the spawn's target runs the agent on another machine than the daemon's.
  readonly remote: boolean;

  // Whether the spawn names a skill folder that is in none of the target's `skillsRoots`.
  readonly hasSkillsOutsideRoots: boolean;
  readonly hasPathWorkspace: boolean;
}

export interface GrantedSpawnHolder {
  readonly id: SessionID;
  readonly scopes: readonly GrantScope[];
  readonly isResumable: (agentSessionID: AgentSessionID) => boolean;
}

// The daemon reads a workspace source and a skill folder from its own host, and
// looks a pull request up with the host's GitHub sign-in. The fleet keeps one row
// per agent session on a target. None of these may reach past the holder's access.
export function findGrantedSpawnRefusal(
  holder: GrantedSpawnHolder,
  spawn: GrantedSpawnRequest,
): string | null {
  const missing = spawn.atcAccess.filter((scope) => !holder.scopes.includes(scope));

  if (missing.length > 0) {
    return `session '${holder.id}' holds atc access ${holder.scopes.join(', ')}, so its spawn cannot grant ${missing.join(', ')}; ask the owner to start a new session with ${missing.join(', ')} in its atcAccess`;
  }

  if (spawn.hasWorkspace) {
    return `session '${holder.id}' holds atc access, so its spawn takes no workspace source; check the work out inside the new session`;
  }

  if (spawn.hasSkills) {
    return `session '${holder.id}' holds atc access, so its spawn takes no skills; set them on the agent in the daemon's config`;
  }

  if (spawn.hasPullRequests) {
    return `session '${holder.id}' holds atc access, so its spawn takes no pull requests in its scope; name their branches, or ask the daemon's owner to add them`;
  }

  if (spawn.resume === true) {
    return `session '${holder.id}' holds atc access, so its spawn names the agent session to resume`;
  }

  if (spawn.resume !== false && !holder.isResumable(spawn.resume)) {
    return `session '${holder.id}' holds atc access, so its spawn resumes only an agent session that a session in its reach holds`;
  }

  return null;
}
