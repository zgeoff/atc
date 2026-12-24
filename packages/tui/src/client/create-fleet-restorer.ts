import { formatError } from '@atc/core';
import { sortSessionViews } from '@atc/protocol';
import { formatDaemonFailure } from '../daemon-link/send-to-daemon';
import type { FleetMirror } from '../fleet/create-fleet-mirror';
import type { DaemonName, SessionKey } from '../fleet/session-key';

export interface FleetRestorerDeps {
  readonly primaryName: DaemonName;
  readonly mirror: Pick<FleetMirror, 'sessions' | 'refresh'>;
  readonly readSize: () => { readonly cols: number; readonly rows: number };
  readonly sendRequest: (
    daemon: DaemonName,
    method: string,
    params?: Readonly<Record<string, unknown>>,
  ) => Promise<Readonly<Record<string, unknown>>>;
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

    // The daemon answers once the first session has its terminal, but the event that marks the
    // session live can reach this client after the answer, so the list is read again first. A
    // failed read leaves the mirror as it was, since the restore itself has already succeeded.
    const primary = {
      sendRequest: (method: string, params?: Readonly<Record<string, unknown>>) =>
        deps.sendRequest(deps.primaryName, method, params),
    };

    await deps.mirror.refresh(deps.primaryName, primary).catch(() => {});

    const first = sortSessionViews(
      deps.mirror.sessions.filter((session) => session.daemon === deps.primaryName),
    ).find((session) => session.alive);

    if (first !== undefined) {
      await deps.attach({ daemon: deps.primaryName, id: first.id });
    }
  };
}
