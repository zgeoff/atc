import { buildTarArchive } from '@atc/core';
import type { SessionLogSpec } from '@atc/plugin-api';
import type { FullTranscriptRow, SessionID } from '@atcx/contract';
import { AtcError } from '@atcx/contract/light';
import { buildGuestSessionDirectory } from './build-guest-session-directory';
import { buildLogCursor } from './build-log-cursor';
import type { ExportChunk, LogExports } from './create-log-exports';
import { createLogHost } from './create-log-host';
import type { LogFolder, LogHost } from './create-log-host';
import type { SessionManager } from './create-session-manager';
import { loadFullTranscriptPage } from './load-full-transcript-page';
import { makeStoredOutputExpander } from './make-stored-output-expander';
import { parseLogCursor } from './parse-log-cursor';
import { pickStoredTranscriptPage } from './pick-stored-transcript-page';
import { readGuestLayout } from './read-guest-layout';
import { isLogSessionID, readSessionLogFiles } from './read-session-log-files';
import type { SessionLogFile } from './read-session-log-files';
import type { Session } from './session';

// A page stays far under the protocol's 1 MiB line cap.
const FULL_PAGE_MAX_BYTES = 262_144;
const EXPORT_MAX_BYTES = 67_108_864;

// The key of a full cursor's count of the rows a store's transcript has returned.
const STORED_ROWS_KEY = 'rows';

interface SessionLogsDeps {
  readonly manager: Pick<
    SessionManager,
    'sessions' | 'findSessionAdapter' | 'findProvider' | 'requireExecution'
  >;
  readonly exports: LogExports;
  readonly secret: Uint8Array;
  readonly log: (message: string) => void;

  // The limit of the bytes an export reads, and of the archive it makes.
  readonly maxExportBytes?: number;
}

export interface FullTranscriptRead {
  readonly rows: readonly FullTranscriptRow[];
  readonly cursor: string;
  readonly more: boolean;
}

type ExportOutcome = ExportChunk | 'missing' | 'unsupported';

export interface SessionLogs {
  readonly loadFullTranscript: (
    id: SessionID,
    caller: string,
    cursor: string | null,
    limit: number,
  ) => Promise<FullTranscriptRead | 'missing' | 'unsupported'>;

  readonly exportSessionLog: (
    id: SessionID,
    caller: string,
    cursor: string | null,
  ) => Promise<ExportOutcome>;
}

interface LocatedLogs {
  readonly host: LogHost;
  readonly where: LogFolder;
  readonly files: readonly SessionLogFile[];
}

export function createSessionLogs(deps: SessionLogsDeps): SessionLogs {
  const manager = deps.manager;
  const maxExportBytes = deps.maxExportBytes ?? EXPORT_MAX_BYTES;

  const locate = async (session: Session, spec: SessionLogSpec): Promise<LocatedLogs | null> => {
    const agentSessionID = session.logAgentSessionID;

    if (agentSessionID === undefined || !isLogSessionID(agentSessionID)) {
      return null;
    }

    // The target the session was bound to may have changed or gone away, and then it refuses as any
    // other command does.
    const provider = manager.requireExecution(session, 'run').provider;
    const isRemote = manager.findProvider(session)?.remote === true;

    const guestSessionDirectory = isRemote
      ? await readGuestLayout(provider, session.hostKey).then(
          (layout) => buildGuestSessionDirectory(layout.directory, session.id),
          () => null,
        )
      : null;

    const home = spec.resolveHome({
      isRemote,
      agentHome: session.agentHome,
      guestSessionDirectory,
    });

    if (home === null || !isSafeHome(home)) {
      throw new AtcError('host_unavailable', 'atc cannot tell where this session keeps its log');
    }

    const host = createLogHost(provider, session.hostKey);

    const found = await readSessionLogFiles(host, spec, { home, agentSessionID });

    return found === null ? null : { host, ...found };
  };

  // An error that a caller sees holds no path and no text of the host, so only an error atc made
  // reaches it as it is.
  const guard = async <T>(id: SessionID, run: () => Promise<T> | T): Promise<T> => {
    try {
      return await run();
    } catch (error) {
      if (
        error instanceof AtcError &&
        error.code === 'target_config_invalid' &&
        'path' in error.data
      ) {
        deps.log(`session ${id}: reading its log failed (${error.message})`);

        throw new AtcError(
          error.code,
          "the daemon's config file cannot be used, so no session runs on any target. Fix the file and restart the daemon",
          { problem: error.data['problem'] },
        );
      }

      if (error instanceof AtcError) {
        throw error;
      }

      const cause =
        error instanceof Error && error.cause instanceof Error
          ? ` after ${error.cause.message}`
          : '';

      deps.log(`session ${id}: reading its log failed (${String(error)}${cause})`);
      throw new AtcError('internal', 'the session log could not be read');
    }
  };

  return {
    loadFullTranscript: (id, caller, cursor, limit) =>
      guard(id, async () => {
        const session = manager.sessions.find((x) => x.id === id);

        if (session === undefined) {
          return 'missing';
        }

        const adapter = manager.findSessionAdapter(session);

        // A transcript the daemon holds reads without the session's target, which may be asleep or
        // gone.
        if (adapter?.readTranscript !== undefined) {
          const start = readFullOffsets(deps.secret, cursor, id, caller)[STORED_ROWS_KEY] ?? 0;

          const page = pickStoredTranscriptPage({
            rows: await adapter.readTranscript(id),
            start,
            limit,
            maxBytes: FULL_PAGE_MAX_BYTES,
          });

          return {
            rows: page.rows,
            cursor: sealFullCursor(deps.secret, id, caller, { [STORED_ROWS_KEY]: page.next }),
            more: page.more,
          };
        }

        const spec = adapter?.logFiles;

        if (spec === undefined) {
          return 'unsupported';
        }

        const offsets = readFullOffsets(deps.secret, cursor, id, caller);

        const located = await locate(session, spec);

        if (located === null) {
          return {
            rows: [],
            cursor: sealFullCursor(deps.secret, id, caller, offsets),
            more: false,
          };
        }

        const readWindow = (name: string, offset: number, length: number) =>
          located.host.readWindow(located.where, name, offset, length);

        const page = await loadFullTranscriptPage({
          logs: located.files.flatMap((file) =>
            file.thread === null ? [] : [{ name: file.name, size: file.size, thread: file.thread }],
          ),
          offsets,
          limit,
          maxBytes: FULL_PAGE_MAX_BYTES,
          parseLine: spec.parseFullLine,
          expandRow:
            spec.findStoredOutput === undefined
              ? undefined
              : makeStoredOutputExpander({
                  findStoredOutput: spec.findStoredOutput,
                  files: located.files,
                  readWindow,
                }),
          readWindow,
        });

        return {
          rows: page.rows,
          cursor: sealFullCursor(deps.secret, id, caller, page.offsets),
          more: page.more,
        };
      }),

    exportSessionLog: (id, caller, cursor) =>
      guard<ExportOutcome>(id, () => {
        const session = manager.sessions.find((x) => x.id === id);

        if (session === undefined) {
          return 'missing';
        }

        const spec = manager.findSessionAdapter(session)?.logFiles;

        if (spec === undefined) {
          return 'unsupported';
        }

        return deps.exports.readChunk({
          session: id,
          caller,
          cursor,
          readArchive: async () => {
            const located = await locate(session, spec);

            if (located === null) {
              throw new AtcError('unsupported_operation', 'the session has no log to export yet', {
                problem: 'no_log',
              });
            }

            return readArchive(located, maxExportBytes);
          },
        });
      }),
  };
}

function isSafeHome(home: string): boolean {
  return home.startsWith('/') && !/[\n\0]/u.test(home);
}

function readFullOffsets(
  secret: Uint8Array,
  cursor: string | null,
  session: SessionID,
  caller: string,
): Record<string, number> {
  if (cursor === null) {
    return {};
  }

  const payload = parseLogCursor(secret, cursor);

  if (
    payload === null ||
    payload.state.kind !== 'full' ||
    payload.session !== session ||
    payload.caller !== caller
  ) {
    throw new AtcError(
      'bad_args',
      'the transcript cursor is not valid for this call; read again without a cursor',
    );
  }

  return payload.state.offsets;
}

function sealFullCursor(
  secret: Uint8Array,
  session: SessionID,
  caller: string,
  offsets: Record<string, number>,
): string {
  return buildLogCursor(secret, { session, caller, state: { kind: 'full', offsets } });
}

const READ_WINDOW_BYTES = 1_048_576;

async function readArchive(located: LocatedLogs, maxBytes: number): Promise<Uint8Array> {
  const total = located.files.reduce((sum, file) => sum + file.size, 0);

  if (total > maxBytes) {
    throw buildTooLargeError(`the session's logs hold ${total} bytes`, total, maxBytes);
  }

  const entries: { path: string; content: Uint8Array }[] = [];
  let readBytes = 0;

  for (const file of located.files) {
    const parts: Uint8Array[] = [];
    let offset = 0;

    // The listing fixed the size, so a log that grows while the export reads it is cut there.
    while (offset < file.size) {
      const length = Math.min(READ_WINDOW_BYTES, file.size - offset);

      const window = await located.host.readWindow(located.where, file.name, offset, length);

      if (window === null || window.bytes.length < length) {
        throw new AtcError('host_unavailable', 'a log of the session went away during the export');
      }

      readBytes += window.readBytes;

      if (readBytes > maxBytes) {
        throw buildTooLargeError(`the session's logs hold ${readBytes} bytes`, readBytes, maxBytes);
      }

      parts.push(window.bytes);

      offset += length;
    }

    entries.push({ path: file.name, content: Buffer.concat(parts) });
  }

  const archive = Bun.gzipSync(Uint8Array.from(buildTarArchive(entries)));

  if (archive.length > maxBytes) {
    throw buildTooLargeError(
      `the archive of the session's logs holds ${archive.length} bytes`,
      archive.length,
      maxBytes,
    );
  }

  return archive;
}

function buildTooLargeError(what: string, size: number, limit: number): AtcError {
  return new AtcError(
    'unsupported_operation',
    `${what}, over the ${limit} byte limit of an export`,
    { problem: 'export_too_large', size, limit },
  );
}
