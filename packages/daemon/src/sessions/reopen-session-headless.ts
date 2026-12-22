import type { SessionID } from '@atcx/contract';
import type { SessionFleetWriter } from '../fleet/create-session-fleet-writer';
import { applySessionState } from './apply-session-state';
import type { SessionRegistry } from './create-session-registry';
import type { SessionCallbacks } from './session-callbacks';

interface ReopenSessionHeadlessDeps {
  readonly registry: Pick<SessionRegistry, 'sessions'>;
  readonly fleet: Pick<SessionFleetWriter, 'emitChange' | 'tryWriteFleet'>;
  readonly callbacks: Pick<SessionCallbacks, 'background' | 'onEvent'>;
}

// A stop leaves a headless session exited with its work kept, and the next submit continues it, so
// the submit takes the session back from exited before its turn starts. A terminal session that
// ended has no terminal either, but only a revive brings it back, so it stays exited.
export function reopenSessionHeadless(deps: ReopenSessionHeadlessDeps, id: SessionID): void {
  const session = deps.registry.sessions.find((x) => x.id === id);

  if (!session || session.keptHeadless !== true || session.state !== 'exited') {
    return;
  }

  applySessionState(session, 'done');

  session.lastMsg = 'waiting for a headless turn';
  session.desired = 'run';
  session.suspended = false;
  delete session.ended;
  delete session.crashed;
  deps.callbacks.onEvent('state', session);
  deps.fleet.emitChange();

  deps.callbacks.background.run('fleet-write event=failed', () =>
    deps.fleet.tryWriteFleet(session.id),
  );
}
