import type { SessionID, SessionWorkspace } from '@atcx/contract';
import { findGitHubRepo } from '../workspace/find-github-repo';

interface HostedSession {
  readonly id: SessionID;
  readonly hostKey: SessionID;
  readonly workspace?: SessionWorkspace;
}

// The session that readied a host names the repo its grants cover. A host whose first session is
// gone keeps the repo of the session asking.
export function findHostRepo(
  sessions: readonly HostedSession[],
  session: HostedSession,
): string | null {
  const host = sessions.find((other) => other.id === session.hostKey) ?? session;

  return host.workspace === undefined ? null : findGitHubRepo(host.workspace.repoURL);
}
