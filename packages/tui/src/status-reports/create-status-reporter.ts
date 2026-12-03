import type { MirrorSession } from '../fleet/to-mirror-session';
import { buildFleetRecords } from './build-fleet-records';
import { formatStatusClear } from './format-status-report';
import { planStatusWrites } from './plan-status-writes';

export interface StatusReporterDeps {
  readonly write: (chunk: string) => void;

  // true once the user's terminal answered the status query
  readonly isSupported: () => boolean;
  readonly readSessions: () => readonly MirrorSession[];
}

export interface StatusReporter {
  // Sends the records that changed since the last call. It sends nothing to a terminal that did not
  // answer the status query.
  readonly report: () => void;

  // Removes every record this TUI sent.
  readonly clear: () => void;
}

export function createStatusReporter(deps: StatusReporterDeps): StatusReporter {
  let sent: ReadonlyMap<string, string> = new Map();

  return {
    report: () => {
      if (!deps.isSupported()) {
        return;
      }

      const plan = planStatusWrites(sent, buildFleetRecords(deps.readSessions()));

      sent = plan.sent;

      if (plan.chunks.length > 0) {
        deps.write(plan.chunks.join(''));
      }
    },

    clear: () => {
      if (sent.size === 0) {
        return;
      }

      sent = new Map();

      deps.write(formatStatusClear(''));
    },
  };
}
