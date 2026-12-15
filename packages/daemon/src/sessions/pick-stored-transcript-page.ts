import type { FullTranscriptRow } from '@atcx/contract';
import { capFullRow } from './cap-full-row';

interface StoredPageRequest {
  // Every row of the transcript, oldest first; a store only ever adds rows at the end.
  readonly rows: readonly FullTranscriptRow[];

  // The number of rows that earlier pages returned.
  readonly start: number;
  readonly limit: number;
  readonly maxBytes: number;
}

// A row may be larger than a page; the cap keeps it inside one protocol line.
const MAX_ROW_BYTES = 524_288;

interface StoredPage {
  readonly rows: FullTranscriptRow[];
  readonly next: number;
  readonly more: boolean;
}

// The page of a transcript an adapter reads whole from a store, from the row after the last one an
// earlier page returned.
export function pickStoredTranscriptPage(req: StoredPageRequest): StoredPage {
  const rows: FullTranscriptRow[] = [];
  let heldBytes = 0;
  let next = req.start;

  for (const row of req.rows.slice(req.start)) {
    if (rows.length >= req.limit) {
      break;
    }

    const capped = capFullRow(row, MAX_ROW_BYTES);
    const rowBytes = Buffer.byteLength(JSON.stringify(capped));

    if (rows.length > 0 && heldBytes + rowBytes > req.maxBytes) {
      break;
    }

    rows.push(capped);

    heldBytes += rowBytes;
    next += 1;
  }

  return { rows, next, more: next < req.rows.length };
}
