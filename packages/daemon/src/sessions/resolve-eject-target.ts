import type { AgentAdapter, HarnessHandle } from '@atc/plugin-api';
import type { SessionID } from '@atcx/contract';
import type { SessionManager } from './create-session-manager';
import type { SessionRuntime } from './create-session-runtime';
import { hasResumableTranscript } from './has-resumable-transcript';
import { pickEjectRefusal } from './pick-eject-refusal';
import { requireSessionPluginDirs } from './require-session-plugin-dirs';
import type { Session } from './session';

interface EjectTarget {
  readonly session: Session;
  readonly adapter: AgentAdapter;
  readonly runtime: SessionRuntime;
  readonly terminal: HarnessHandle;
}

type EjectTargetManager = Pick<
  SessionManager,
  'sessions' | 'findSessionAdapter' | 'findProvider' | 'requireExecution'
>;

// Makes every eligibility decision of an eject, and nothing else: it kills nothing and writes
// nothing, so each refusal, returned or thrown, leaves the terminal running.
export function resolveEjectTarget(
  manager: EjectTargetManager,
  id: SessionID,
  findRuntime: (sessionID: SessionID) => SessionRuntime | undefined,
): EjectTarget | 'missing' | 'unsupported' | 'no_transcript' {
  const session = manager.sessions.find((x) => x.id === id);

  if (session === undefined) {
    return 'missing';
  }

  const adapter = manager.findSessionAdapter(session);
  const runtime = findRuntime(id);
  const terminal = session.pty;

  const refusal = pickEjectRefusal({
    hasHeadless: adapter !== null && adapter.headless !== null,
    hasResumableTranscript: hasResumableTranscript(manager, id, manager.findSessionAdapter),
    hasRuntime: runtime !== undefined,
    hasTerminal: terminal !== null,
    hasAgentSession: session.agentSessionID !== undefined,
  });

  if (refusal !== null || adapter === null || runtime === undefined || terminal === null) {
    return refusal ?? 'missing';
  }

  manager.requireExecution(session, 'kill');
  manager.requireExecution(session, 'headless');

  requireSessionPluginDirs(manager, session, adapter);

  return { session, adapter, runtime, terminal };
}
