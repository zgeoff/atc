import type { AgentSessionID, SessionID } from '@atcx/contract';
import type { TargetGrant } from './build-target-access-from-grants';
import { isSpawnedByPrincipal } from './is-spawned-by-principal';

interface ConversationHolder extends TargetGrant {
  readonly id: SessionID;
  readonly parent: SessionID | null;
  readonly spawner: SessionID | null;
  readonly spawnerPrincipal?: string | undefined;
  readonly agentSessionID?: AgentSessionID | undefined;
  readonly logAgentSessionID?: AgentSessionID | undefined;
}

export interface WantedResume extends TargetGrant {
  readonly agentSessionID: AgentSessionID;
}

// The daemon binds a resumed conversation's full log to the new session, so a principal resumes
// only a conversation whose full log it may read. An agent can move its session onto a conversation
// that another session holds, so that alone gives the principal no claim to it.
export function isResumableByPrincipal(
  sessions: readonly ConversationHolder[],
  wanted: WantedResume,
  principal: string,
): boolean {
  const holders = sessions.filter(
    (session) =>
      session.agentSessionID === wanted.agentSessionID ||
      session.logAgentSessionID === wanted.agentSessionID,
  );

  // An id that a session holds on one target says nothing about a log on another.
  const own = holders.filter(
    (holder) =>
      holder.target === wanted.target &&
      holder.targetIdentity === wanted.targetIdentity &&
      isSpawnedByPrincipal(sessions, holder.id, principal),
  );

  return (
    own.some((holder) => holder.logAgentSessionID === wanted.agentSessionID) ||
    (own.length > 0 && own.length === holders.length)
  );
}
