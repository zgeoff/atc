import type { SessionID, SessionLifecycle } from '@atcx/contract';
import type { SessionFleetWriter } from '../fleet/create-session-fleet-writer';
import type { SessionRegistry } from './create-session-registry';
import type { SessionCallbacks } from './session-callbacks';

interface UpdateHeadlessLifecycleDeps {
  readonly registry: Pick<SessionRegistry, 'sessions'>;
  readonly fleet: Pick<SessionFleetWriter, 'emitChange'>;
  readonly callbacks: Pick<SessionCallbacks, 'onEvent'>;
}

export interface HeadlessLifecycleChanges {
  readonly turnRunning?: boolean;
  readonly vm?: SessionLifecycle['vm'];
}

// A headless session has no terminal whose end reports its process or its host, so its turns and
// the host reads report them here.
export function updateHeadlessLifecycle(
  deps: UpdateHeadlessLifecycleDeps,
  id: SessionID,
  changes: HeadlessLifecycleChanges,
): void {
  const session = deps.registry.sessions.find((x) => x.id === id);

  if (session === undefined) {
    return;
  }

  const turnRunning = changes.turnRunning ?? session.turnRunning;
  const vm = changes.vm ?? session.vm;

  if (turnRunning === session.turnRunning && vm === session.vm) {
    return;
  }

  session.turnRunning = turnRunning;
  session.vm = vm;

  deps.callbacks.onEvent('state', session);
  deps.fleet.emitChange();
}
