import type { SessionID } from '@atcx/contract';
import type { HostStateRead } from './collect-host-state-reads';
import { isHeadlessSession } from './is-headless-session';
import type { Session } from './session';

type UpdateSession = Pick<
  Session,
  'id' | 'mode' | 'keptHeadless' | 'pty' | 'turnRunning' | 'hostKey' | 'target' | 'vm'
>;

// The sessions a finished read may still report on. A terminal or a turn that started on the host
// during the read woke it, and a session whose host state changed since has a newer report.
export function collectHostStateUpdates(
  read: HostStateRead,
  sessions: readonly UpdateSession[],
): SessionID[] {
  const onHost = sessions.filter(
    (session) => session.hostKey === read.hostKey && session.target === read.target,
  );

  if (onHost.some((session) => session.pty !== null || session.turnRunning)) {
    return [];
  }

  return read.sessions
    .filter((view) =>
      onHost.some(
        (session) => session.id === view.id && isHeadlessSession(session) && session.vm === view.vm,
      ),
    )
    .map((view) => view.id);
}
