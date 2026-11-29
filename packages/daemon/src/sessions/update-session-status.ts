import type { SessionID } from '@atcx/contract';
import { match } from 'ts-pattern';
import type { SessionFleetWriter } from '../fleet/create-session-fleet-writer';
import { applySessionState } from './apply-session-state';
import type { SessionRegistry } from './create-session-registry';
import type { SessionCallbacks } from './session-callbacks';
import type { StatusRecord } from './types';

interface UpdateSessionStatusDeps {
  readonly registry: Pick<SessionRegistry, 'sessions' | 'watchedIDs'>;
  readonly fleet: Pick<SessionFleetWriter, 'emitChange'>;
  readonly callbacks: Pick<SessionCallbacks, 'onEvent'>;
}

// Takes the session's state from the record the agent reported about itself.
export function updateSessionStatus(
  deps: UpdateSessionStatusDeps,
  id: SessionID,
  root: StatusRecord,
): boolean {
  const session = deps.registry.sessions.find((x) => x.id === id);

  if (session === undefined || session.pty === null || session.state === 'exited') {
    return false;
  }

  // A turn that ends under the owner's eyes leaves nothing unseen.
  const state = root.state === 'done' && deps.registry.watchedIDs.has(id) ? 'idle' : root.state;
  const kind = state === 'blocked' ? root.kind : null;
  const message = root.message ?? pickMessage(root.state);

  const isChange =
    session.state !== state ||
    (session.kind ?? null) !== kind ||
    (session.progress ?? null) !== root.progress ||
    session.lastMsg !== message;

  if (!isChange) {
    return false;
  }

  applySessionState(session, state, kind ?? undefined);

  if (root.progress !== null) {
    session.progress = root.progress;
  }

  session.lastMsg = message;

  deps.callbacks.onEvent('state', session);
  deps.fleet.emitChange();

  return true;
}

// What a report that carries no msg says about its state. Each report replaces the one before it
// whole, so an old msg never stays beside a newer state.
function pickMessage(state: StatusRecord['state']): string {
  return match(state)
    .with('working', () => 'working')
    .with('blocked', () => 'needs input')
    .with('error', () => 'turn failed')
    .with('done', () => 'turn done')
    .otherwise(() => 'waiting for a prompt');
}
