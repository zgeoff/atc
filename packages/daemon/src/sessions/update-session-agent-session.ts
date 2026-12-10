import type { AgentSessionID, SessionID } from '@atcx/contract';
import type { SessionFleetWriter } from '../fleet/create-session-fleet-writer';
import type { SessionRegistry } from './create-session-registry';

interface UpdateSessionAgentSessionDeps {
  readonly registry: Pick<SessionRegistry, 'sessions'>;
  readonly fleet: Pick<SessionFleetWriter, 'tryWriteFleet'>;
}

// Keeps the agent session a headless turn reported starting under, so the next turn resumes it.
export function updateSessionAgentSession(
  deps: UpdateSessionAgentSessionDeps,
  id: SessionID,
  agentSessionID: AgentSessionID,
): void {
  const session = deps.registry.sessions.find((x) => x.id === id);

  if (session === undefined || session.agentSessionID === agentSessionID) {
    return;
  }

  session.agentSessionID = agentSessionID;
  void deps.fleet.tryWriteFleet(id);
}
