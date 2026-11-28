import type { FleetRecord } from './build-fleet-records';
import { formatStatusClear, formatStatusReport } from './format-status-report';

export interface StatusWrites {
  // what to write to the terminal, in order
  readonly chunks: string[];

  // what the terminal holds after the writes, by record id
  readonly sent: Map<string, string>;
}

// Works out the reports that bring the terminal's records, held in `sent`, to `records`. Only a
// record that changed gets a report. A clear takes the records under it too, so a record that
// outlives its parent is sent again.
export function planStatusWrites(
  sent: ReadonlyMap<string, string>,
  records: readonly FleetRecord[],
): StatusWrites {
  const next = new Map(sent);

  const chunks: string[] = [];

  const wanted = new Set(records.map((record) => record.id));

  for (const id of [...sent.keys()].toSorted(byDepth)) {
    if (!wanted.has(id) && next.has(id)) {
      chunks.push(formatStatusClear(id));

      for (const held of next.keys()) {
        if (held === id || held.startsWith(`${id}/`)) {
          next.delete(held);
        }
      }
    }
  }

  for (const record of records.toSorted((left, right) => byDepth(left.id, right.id))) {
    const report = formatStatusReport(record);

    if (next.get(record.id) !== report) {
      chunks.push(report);
      next.set(record.id, report);
    }
  }

  return { chunks, sent: next };
}

function byDepth(left: string, right: string): number {
  return depthOf(left) - depthOf(right) || left.localeCompare(right);
}

function depthOf(id: string): number {
  return id === '' ? 0 : id.split('/').length;
}
