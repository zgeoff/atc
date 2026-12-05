import { createHash } from 'node:crypto';
import type { FullTranscriptRow } from '@atcx/contract';
import { capFullRow } from './cap-full-row';
import type { TranscriptWindow } from './types';

interface ConversationLog {
  readonly name: string;
  readonly size: number;
  readonly thread: string;
}

export interface FullPageRequest {
  // The conversation logs, the main one first.
  readonly logs: readonly ConversationLog[];

  // The offset to read from in each log, by the key of the log; a log without one starts at 0.
  readonly offsets: Readonly<Record<string, number>>;
  readonly limit: number;
  readonly maxBytes: number;
  readonly parseLine: (line: string, thread: string) => FullTranscriptRow | null;

  // Fills in a row that keeps only a preview of what it reports.
  readonly expandRow?: ((row: FullTranscriptRow) => Promise<FullTranscriptRow>) | undefined;
  readonly readWindow: (
    name: string,
    offset: number,
    length: number,
  ) => Promise<TranscriptWindow | null>;
}

export interface FullPage {
  readonly rows: FullTranscriptRow[];
  readonly offsets: Record<string, number>;
  readonly more: boolean;
}

const WINDOW_BYTES = 1_048_576;

// A cursor holds one offset for each log it tracks, and the protocol refuses a request line over
// 1 MiB. At about 30 bytes an offset, 10,000 logs keep a cursor near 300 KB.
const MAX_TRACKED_LOGS = 10_000;
const COMPRESSED_LOG_SUFFIX = '.zst';

// The key of a log in a cursor, so a cursor names no file.
export function toLogKey(name: string): string {
  return createHash('sha256').update(name).digest('hex').slice(0, 16);
}

export async function loadFullTranscriptPage(req: FullPageRequest): Promise<FullPage> {
  const logs = req.logs.slice(0, MAX_TRACKED_LOGS);

  const tracked = new Set(logs.map((log) => toLogKey(log.name)));

  // A cursor keeps only the offsets of the logs the session lists now, so it never grows past them.
  const offsets: Record<string, number> = Object.fromEntries(
    Object.entries(req.offsets).filter(([key]) => tracked.has(key)),
  );

  const sizes: Record<string, number> = {};

  const unfinished = new Set<string>();

  const rows: FullTranscriptRow[] = [];
  const held = { bytes: 0 };
  let isFull = false;

  const decoder = new TextDecoder();

  const leftOutBytes = req.logs.slice(MAX_TRACKED_LOGS).reduce((sum, log) => sum + log.size, 0);

  // The first page says once that the logs past the limit are not read.
  if (leftOutBytes > 0 && Object.keys(req.offsets).length === 0) {
    placeRow(rows, held, buildOmittedRow('main', leftOutBytes), req);

    const [first] = logs;

    isFull = rows.length >= req.limit;

    // The next page must not say it again, so the cursor marks the first log as started.
    if (isFull && first !== undefined) {
      offsets[toLogKey(first.name)] = 0;
    }
  }

  for (const log of isFull ? [] : logs) {
    const key = toLogKey(log.name);

    // A compressed log cannot be read in windows. The first page that reaches it says how many
    // bytes of it are left out, and the cursor then counts it as read.
    if (log.name.endsWith(COMPRESSED_LOG_SUFFIX)) {
      sizes[key] = log.size;

      if (offsets[key] === undefined) {
        isFull = placeRow(rows, held, buildOmittedRow(log.thread, log.size), req) === 'over';

        if (!isFull) {
          offsets[key] = log.size;
          isFull = rows.length >= req.limit;
        }
      }

      if (isFull) {
        break;
      }

      continue;
    }

    let offset = offsets[key] ?? 0;

    // A log that shrank, or was replaced, reads again from its start.
    if (offset > log.size) {
      offset = 0;
    }

    let skippedBytes = 0;
    let isSkipping = false;
    let skippedFromOffset = 0;

    sizes[key] = log.size;

    while (!isFull) {
      const window = await req.readWindow(log.name, offset, WINDOW_BYTES);

      if (window === null) {
        break;
      }

      sizes[key] = window.size;

      // A log that shrank after the listing reads again from its start.
      if (offset > window.size) {
        offset = 0;
        continue;
      }

      if (offset >= window.size) {
        break;
      }

      const length = Math.min(WINDOW_BYTES, window.size - offset);
      const chunk = window.bytes.subarray(0, length);
      let lineStart = 0;
      let newline = chunk.indexOf(0x0a, lineStart);

      if (newline === -1) {
        // The log ends in a line the agent is still writing.
        if (chunk.length < length || offset + chunk.length >= window.size) {
          unfinished.add(key);
          break;
        }

        if (!isSkipping) {
          skippedFromOffset = offset;
        }

        isSkipping = true;
        skippedBytes += chunk.length;
        offset += chunk.length;
        continue;
      }

      while (newline !== -1) {
        const startOfLine = lineStart;
        const lineBytes = newline - startOfLine;

        lineStart = newline + 1;

        const wasSkipping = isSkipping;

        const parsedRow = wasSkipping
          ? buildOmittedRow(log.thread, skippedBytes + lineBytes)
          : req.parseLine(decoder.decode(chunk.subarray(startOfLine, newline)), log.thread);

        const row =
          parsedRow === null || req.expandRow === undefined
            ? parsedRow
            : await req.expandRow(parsedRow);

        isSkipping = false;
        skippedBytes = 0;

        if (placeRow(rows, held, row, req) === 'over') {
          // A line that began in an earlier window is read again whole on the next page.
          offset = wasSkipping ? skippedFromOffset : offset + startOfLine;
          isFull = true;
          break;
        }

        if (rows.length >= req.limit) {
          offset += lineStart;
          isFull = true;
          break;
        }

        newline = chunk.indexOf(0x0a, lineStart);
      }

      if (!isFull) {
        offset += lineStart;
      }
    }

    // A line that a log ends in, over a window long, is read again whole once it is finished.
    if (isSkipping) {
      offset = skippedFromOffset;

      unfinished.add(key);
    }

    offsets[key] = offset;

    if (isFull) {
      break;
    }
  }

  const more =
    isFull ||
    logs.some((log) => {
      const key = toLogKey(log.name);

      return !unfinished.has(key) && (offsets[key] ?? 0) < (sizes[key] ?? 0);
    });

  return { rows, offsets, more };
}

// A row may be larger than a page; the cap keeps it inside one protocol line.
const MAX_ROW_BYTES = 524_288;

interface HeldBytes {
  bytes: number;
}

// Adds the row to the page, unless the page already holds a row and this one would pass its byte
// budget.
function placeRow(
  rows: FullTranscriptRow[],
  held: HeldBytes,
  row: FullTranscriptRow | null,
  req: FullPageRequest,
): 'placed' | 'over' {
  if (row === null) {
    return 'placed';
  }

  const capped = capFullRow(row, MAX_ROW_BYTES);
  const rowBytes = Buffer.byteLength(JSON.stringify(capped));

  if (rows.length > 0 && held.bytes + rowBytes > req.maxBytes) {
    return 'over';
  }

  rows.push(capped);

  held.bytes += rowBytes;

  return 'placed';
}

function buildOmittedRow(thread: string, bytes: number): FullTranscriptRow {
  return {
    thread,
    role: 'system',
    at: null,
    blocks: [{ type: 'omitted', bytes }],
    truncated: false,
  };
}
