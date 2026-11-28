import type { SessionID } from '@atcx/contract';
import type { SessionFleetWriter } from '../fleet/create-session-fleet-writer';
import { applySessionState } from './apply-session-state';
import type { SessionRegistry } from './create-session-registry';
import type { SessionCallbacks } from './session-callbacks';

interface UpdateSessionAttentionDeps {
  readonly registry: Pick<SessionRegistry, 'sessions'>;
  readonly fleet: Pick<SessionFleetWriter, 'emitChange'>;
  readonly callbacks: Pick<SessionCallbacks, 'onEvent'>;
}

export function updateSessionAttention(
  deps: UpdateSessionAttentionDeps,
  id: SessionID,
  state: 'blocked' | 'working' | 'done',
  message: string,
): boolean {
  const session = deps.registry.sessions.find((x) => x.id === id);

  if (!session || session.pty === null || session.state === state) {
    return false;
  }

  const isRaise = state === 'blocked' && session.state !== 'exited';

  // A wait that a hook named is the agent's to end, so the screen never lowers it.
  const isLower =
    state !== 'blocked' && session.state === 'blocked' && session.blockedKind === undefined;

  if (!isRaise && !isLower) {
    return false;
  }

  applySessionState(session, state);

  session.lastMsg = message;

  deps.callbacks.onEvent('state', session);
  deps.fleet.emitChange();

  return true;
}
