import type { AgentSessionID, GrantScope, SessionID } from '@atcx/contract';
import type { TargetGrant } from './build-target-access-from-grants';

interface SessionLinks {
  readonly parent: SessionID | null;
  readonly spawner: SessionID | null;
  readonly spawnerPrincipal?: string | null | undefined;
}

interface LogSession extends SessionLinks, TargetGrant {
  readonly id: SessionID;
  readonly atcAccess?: readonly GrantScope[] | undefined;
  readonly logAgentSessionID?: AgentSessionID | undefined;
}

// The session may still be starting, and then the list doesn't hold it yet.
interface LogReader extends SessionLinks, TargetGrant {
  readonly id: SessionID;
  readonly atcAccess?: readonly GrantScope[] | null | undefined;
}

interface WantedLog {
  readonly agentSessionID: AgentSessionID;

  // True only when the conversation began empty in this session.
  readonly isNew: boolean;
}

// Binding a conversation's log to a session gives the log to each principal and each session with
// atc access that the session descends from. An older conversation can be anyone's, so all of them
// must already read its log through another session.
export function isLogBindable(
  sessions: readonly LogSession[],
  session: LogReader,
  wanted: WantedLog,
): boolean {
  const readers = collectLogReaders(sessions, session);

  if (wanted.isNew || readers.size === 0) {
    return true;
  }

  return sessions.some(
    (other) =>
      other.logAgentSessionID === wanted.agentSessionID &&
      other.target === session.target &&
      other.targetIdentity === session.targetIdentity &&
      hasEvery(collectLogReaders(sessions, other), readers),
  );
}

function collectLogReaders(sessions: readonly LogSession[], session: LogReader): Set<string> {
  const byID = new Map(sessions.map((listed) => [listed.id, listed]));
  const readers = new Set<string>();
  const visited = new Set<SessionID>();

  const pending: SessionID[] = [];

  const addLinks = (links: SessionLinks): void => {
    if (typeof links.spawnerPrincipal === 'string') {
      readers.add(`principal:${links.spawnerPrincipal}`);
    }

    pending.push(...[links.parent, links.spawner].filter((link) => link !== null));
  };

  if ((session.atcAccess?.length ?? 0) > 0) {
    readers.add(`session:${session.id}`);
  }

  addLinks(session);

  pending.push(session.id);

  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    const listed = byID.get(next);

    if (listed !== undefined && !visited.has(next)) {
      visited.add(next);

      if (listed.atcAccess !== undefined && listed.atcAccess.length > 0) {
        readers.add(`session:${next}`);
      }

      addLinks(listed);
    }
  }

  return readers;
}

function hasEvery(held: ReadonlySet<string>, wanted: ReadonlySet<string>): boolean {
  return [...wanted].every((reader) => held.has(reader));
}
