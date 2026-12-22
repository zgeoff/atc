import type { SessionState } from '@atc/protocol';
import type { SessionID, SessionLifecycle } from '@atcx/contract';
import type { SessionFleetWriter } from '../fleet/create-session-fleet-writer';
import type { SessionHarnesses } from './create-session-harnesses';
import type { SessionRegistry } from './create-session-registry';
import type { Session } from './session';
import type { SessionCallbacks } from './session-callbacks';
import { updateSessionSurfaceState } from './update-session-surface-state';

interface UpdateHeadlessLifecycleDeps {
  readonly registry: Pick<SessionRegistry, 'sessions' | 'watchedIDs'>;
  readonly fleet: Pick<SessionFleetWriter, 'emitChange' | 'tryUpdateFleetEntry'>;
  readonly callbacks: Pick<SessionCallbacks, 'background' | 'onEvent'>;

  readonly harnesses: Pick<SessionHarnesses, 'unconfirmedEnds' | 'updateEndConfirmed'>;
}

export interface HeadlessLifecycleChanges {
  readonly turnRunning?: boolean;
  readonly vm?: SessionLifecycle['vm'];

  // True when a turn readied the host just now, so every session on it is awake. A host read may
  // have started before a sleep, so its result leaves the other sessions as they read.
  readonly wakesHost?: true;

  // False when the provider lost the turn's process rather than saw it exit.
  readonly endConfirmed?: boolean;

  // The state the turn's start or end leaves, published in the same event as the lifecycle.
  readonly surface?: {
    readonly state: SessionState;
    readonly message: string;
    readonly result?: string | undefined;
  };
}

// A headless session has no terminal whose end reports its process or its host, so its turns and
// the host reads report them here, each change in one event.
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
  const wasConfirmed = !deps.harnesses.unconfirmedEnds.has(id);
  const endConfirmed = changes.endConfirmed ?? wasConfirmed;

  const isChanged =
    turnRunning !== session.turnRunning || vm !== session.vm || endConfirmed !== wasConfirmed;

  session.turnRunning = turnRunning;
  session.vm = vm;

  if (changes.wakesHost === true) {
    wakeSiblings(deps, session);
  }

  deps.harnesses.updateEndConfirmed(id, endConfirmed);

  if (changes.surface !== undefined) {
    updateSessionSurfaceState(deps, { id, ...changes.surface });

    return;
  }

  if (isChanged) {
    deps.callbacks.onEvent('state', session);
    deps.fleet.emitChange();
  }
}

// A host that wakes for one session wakes for every session on it, so a sibling that read asleep
// before must not keep that reading until the next poll.
function wakeSiblings(deps: UpdateHeadlessLifecycleDeps, session: Session): void {
  for (const sibling of deps.registry.sessions) {
    if (
      sibling !== session &&
      sibling.hostKey === session.hostKey &&
      sibling.target === session.target &&
      sibling.vm === 'asleep'
    ) {
      sibling.vm = 'awake';

      deps.callbacks.onEvent('state', sibling);
    }
  }
}
