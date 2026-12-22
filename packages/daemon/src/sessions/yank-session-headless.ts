import type { SessionID } from '@atcx/contract';
import type { SessionFleetWriter } from '../fleet/create-session-fleet-writer';
import { applySessionState } from './apply-session-state';
import type { SessionRegistry } from './create-session-registry';
import type { Session } from './session';
import type { SessionCallbacks } from './session-callbacks';

interface YankSessionHeadlessDeps {
  readonly registry: Pick<SessionRegistry, 'sessions'>;
  readonly fleet: Pick<SessionFleetWriter, 'emitChange' | 'tryWriteFleet'>;
  readonly callbacks: Pick<SessionCallbacks, 'background' | 'onEvent'>;
}

export function yankSessionHeadless(deps: YankSessionHeadlessDeps, id: SessionID): Session | null {
  const session = deps.registry.sessions.find((x) => x.id === id);

  if (!session || session.pty === null || session.agentSessionID === undefined) {
    return null;
  }

  const pty = session.pty;

  session.pty = null;
  session.mode = 'headless';
  session.keptHeadless = true;

  // A headless run has no terminal to report, so its hooks set its state again.
  delete session.isStatusReporting;
  applySessionState(session, 'working');

  session.lastMsg = 'ejected to headless';

  pty.kill();
  deps.callbacks.onEvent('state', session);
  deps.fleet.emitChange();

  deps.callbacks.background.run('fleet-write event=failed', () =>
    deps.fleet.tryWriteFleet(session.id),
  );

  return session;
}
