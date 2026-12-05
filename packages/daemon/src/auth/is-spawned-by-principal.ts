import type { SessionID } from '@atcx/contract';

interface SpawnedMember {
  readonly id: SessionID;
  readonly parent: SessionID | null;
  readonly spawner: SessionID | null;
  readonly spawnerPrincipal?: string | undefined;
}

// A session is the principal's when the principal's request spawned it, or when the session it
// descends from is: a sub-session, and a session that one of its tree spawned. A session that the
// daemon never recorded a principal for is no principal's.
export function isSpawnedByPrincipal(
  sessions: readonly SpawnedMember[],
  id: SessionID,
  principal: string,
): boolean {
  const byID = new Map(sessions.map((session) => [session.id, session]));
  const visited = new Set<SessionID>();

  const pending: SessionID[] = [id];

  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    if (!visited.has(next)) {
      visited.add(next);

      const session = byID.get(next);

      if (session?.spawnerPrincipal === principal) {
        return true;
      }

      pending.push(...collectLinks(session));
    }
  }

  return false;
}

function collectLinks(session: SpawnedMember | undefined): SessionID[] {
  return [session?.parent ?? null, session?.spawner ?? null].filter((link) => link !== null);
}
