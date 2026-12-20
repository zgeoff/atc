import { isSessionOpen } from '@atc/protocol';

interface ListedSession {
  readonly id: string;
  readonly name: string;
  readonly alive: boolean;
  readonly mode?: string | undefined;
  readonly state: string;
}

export function collectNamedSessions(
  sessions: readonly ListedSession[],
  name: string,
): { id: string; alive: boolean; open: boolean }[] {
  return sessions
    .filter((session) => session.name === name)
    .map((session) => ({ id: session.id, alive: session.alive, open: isSessionOpen(session) }));
}
