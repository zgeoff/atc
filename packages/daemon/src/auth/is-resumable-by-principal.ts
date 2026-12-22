import type { AgentSessionID, SessionID } from '@atcx/contract';
import { isSpawnedByPrincipal } from './is-spawned-by-principal';

interface ConversationHolder {
  readonly id: SessionID;
  readonly parent: SessionID | null;
  readonly spawner: SessionID | null;
  readonly spawnerPrincipal?: string | undefined;
  readonly agentSessionID?: AgentSessionID | undefined;
  readonly logAgentSessionID?: AgentSessionID | undefined;
}

// The daemon binds a resumed conversation's full log to the new session, so a principal resumes
// only a conversation whose full log it may read. An agent can move its session onto a conversation
// that another session holds, so that alone gives the principal no claim to it.
export function isResumableByPrincipal(
  sessions: readonly ConversationHolder[],
  agentSessionID: AgentSessionID,
  principal: string,
): boolean {
  const holders = sessions.filter(
    (session) =>
      session.agentSessionID === agentSessionID || session.logAgentSessionID === agentSessionID,
  );

  const own = holders.filter((holder) => isSpawnedByPrincipal(sessions, holder.id, principal));

  return (
    own.some((holder) => holder.logAgentSessionID === agentSessionID) ||
    (own.length > 0 && own.length === holders.length)
  );
}
