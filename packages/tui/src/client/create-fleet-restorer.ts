import { formatError } from '@atc/core';
import { sortSessionViews } from '@atc/protocol';
import { formatDaemonFailure } from '../daemon-link/send-to-daemon';
import type { FleetMirror } from '../fleet/create-fleet-mirror';
import type { DaemonName, SessionKey } from '../fleet/session-key';

export interface FleetRestorerDeps {
  readonly primaryName: DaemonName;
  readonly mirror: Pick<FleetMirror, 'sessions'>;
  readonly readSize: () => { readonly cols: number; readonly rows: number };
  readonly sendRequest: (
    daemon: DaemonName,
    method: string,
    params?: Readonly<Record<string, unknown>>,
  ) => Promise<unknown>;
  readonly attach: (key: SessionKey) => Promise<void>;
  readonly showHomeNotice: (text: string) => void;
}

// Restores the primary daemon's stored fleet, then attaches the first session that lives.
export function createFleetRestorer(deps: FleetRestorerDeps): () => Promise<void> {
  return async () => {
    try {
      await deps.sendRequest(deps.primaryName, 'fleet.restore', deps.readSize());
    } catch (error) {
      // The local daemon's failures have no daemon name to report under, so they show bare.
      deps.showHomeNotice(formatDaemonFailure(deps.primaryName, error) ?? formatError(error));

      return;
    }

    const first = sortSessionViews(
      deps.mirror.sessions.filter((session) => session.daemon === deps.primaryName),
    ).find((session) => session.alive);

    if (first !== undefined) {
      await deps.attach({ daemon: deps.primaryName, id: first.id });
    }
  };
}
