import { truncateDetail, truncateToBytes } from '@atc/core';
import type { SessionState } from '@atc/protocol';
import type { SessionID } from '@atcx/contract';
import type { SessionFleetWriter } from '../fleet/create-session-fleet-writer';
import { applySessionState } from './apply-session-state';
import type { SessionRegistry } from './create-session-registry';
import type { SessionCallbacks } from './session-callbacks';

interface UpdateSessionSurfaceStateDeps {
  readonly registry: Pick<SessionRegistry, 'sessions' | 'watchedIDs'>;
  readonly fleet: Pick<SessionFleetWriter, 'emitChange' | 'tryUpdateFleetEntry'>;
  readonly callbacks: Pick<SessionCallbacks, 'background' | 'onEvent'>;
}

interface SurfaceStateUpdate {
  readonly id: SessionID;
  readonly state: SessionState;
  readonly message: string;
  readonly result?: string | undefined;
}

export function updateSessionSurfaceState(
  deps: UpdateSessionSurfaceStateDeps,
  update: SurfaceStateUpdate,
): void {
  const session = deps.registry.sessions.find((x) => x.id === update.id);

  if (!session || session.mode !== 'headless') {
    return;
  }

  // A turn that ends under the owner's eyes leaves nothing unseen.
  const isWatched = update.state === 'done' && deps.registry.watchedIDs.has(session.id);
  const state = isWatched ? 'idle' : update.state;

  applySessionState(session, state);

  session.lastMsg = update.message;

  if (update.state === 'error') {
    session.lastDetail = truncateDetail(update.message);
  }

  if (update.result !== undefined) {
    const result = truncateToBytes(update.result, 16_384);

    session.result = result;
    session.lastDetail = truncateDetail(update.result);

    deps.callbacks.background.run('fleet-write event=failed', () =>
      deps.fleet.tryUpdateFleetEntry(session.id, { result }),
    );
  }

  deps.callbacks.onEvent('state', session);
  deps.fleet.emitChange();
}
