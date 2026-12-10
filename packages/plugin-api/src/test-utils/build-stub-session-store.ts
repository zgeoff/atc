import type { SessionID } from '@atcx/contract';
import type { CurrentTurns, HarnessRelay, SessionStore } from '../index';

interface StubConnection {
  readonly firstLine: string;
  readonly relay: HarnessRelay;
  readonly turns: CurrentTurns;
}

interface StubSessionStore extends SessionStore {
  readonly connections: StubConnection[];
  readonly removed: SessionID[];
  readonly closed: { count: number };
}

// Takes every connection whose first line is `hello`, and records what the daemon asks of it.
export function buildStubSessionStore(hello: string): StubSessionStore {
  const connections: StubConnection[] = [];
  const removed: SessionID[] = [];
  const closed = { count: 0 };

  return {
    connections,
    removed,
    closed,
    openConnection: (firstLine, relay, turns) => {
      if (firstLine !== hello) {
        return false;
      }

      connections.push({ firstLine, relay, turns });

      return true;
    },
    removeStore: (session) => {
      removed.push(session);

      return Promise.resolve();
    },
    close: () => {
      closed.count += 1;

      return Promise.resolve();
    },
  };
}
