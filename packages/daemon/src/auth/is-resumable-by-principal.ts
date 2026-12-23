import type { AgentSessionID, SessionID } from '@atcx/contract';
import type { TargetGrant } from './build-target-access-from-grants';
import { isSpawnedByPrincipal } from './is-spawned-by-principal';

interface LogHolder extends TargetGrant {
  readonly id: SessionID;
  readonly parent: SessionID | null;
  readonly spawner: SessionID | null;
  readonly spawnerPrincipal?: string | undefined;
  readonly logAgentSessionID?: AgentSessionID | undefined;
}

export interface WantedResume extends TargetGrant {
  readonly agentSessionID: AgentSessionID;
}

// The daemon binds a resumed conversation's full log to the new session, so a principal resumes
// only one whose log its own session is bound to. An agent can move its session onto any
// conversation on its host, so the conversation a session is on gives the principal no claim.
export function isResumableByPrincipal(
  sessions: readonly LogHolder[],
  wanted: WantedResume,
  principal: string,
): boolean {
  return sessions.some(
    (session) =>
      session.logAgentSessionID === wanted.agentSessionID &&
      session.target === wanted.target &&
      session.targetIdentity === wanted.targetIdentity &&
      isSpawnedByPrincipal(sessions, session.id, principal),
  );
}
