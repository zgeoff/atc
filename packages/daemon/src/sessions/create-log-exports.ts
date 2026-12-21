import { randomUUID } from 'node:crypto';
import { rmSync } from 'node:fs';
import { mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { SessionID } from '@atcx/contract';
import { AtcError } from '@atcx/contract/light';
import type { Clock } from '@zgeoff/std';
import { buildLogCursor } from './build-log-cursor';
import { parseLogCursor } from './parse-log-cursor';

// The encoded chunk, which base64 makes a third larger, stays under the protocol's 1 MiB line.
const EXPORT_CHUNK_BYTES = 700_000;
const EXPORT_MAX_STORAGE_BYTES = 536_870_912;
const EXPORT_SNAPSHOT_TTL_MS = 600_000;
const EXPORT_MAX_BUILDS_PER_CALLER = 2;

interface LogExportsDeps {
  readonly directory: string;
  readonly clock: Pick<Clock, 'now'>;
  readonly secret: Uint8Array;
  readonly maxStorageBytes?: number;
}

interface Snapshot {
  readonly id: string;
  readonly key: string;
  readonly path: string;
  readonly size: number;
  lastReadAtMs: number;
}

interface ExportRequest {
  readonly session: SessionID;
  readonly caller: string;
  readonly cursor: string | null;

  // Builds the archive. It runs once per export, on the first call.
  readonly readArchive: () => Promise<Uint8Array>;
}

export interface ExportChunk {
  readonly data: string;
  readonly offset: number;
  readonly size: number;
  readonly cursor: string | null;
}

export interface LogExports {
  readonly readChunk: (request: ExportRequest) => Promise<ExportChunk>;

  // Removes each snapshot that has gone its lifetime without a read.
  readonly sweep: () => Promise<void>;
  readonly dispose: () => void;
}

// Keeps each export as a file, so the chunks of one export come from the same bytes while the
// session goes on writing, and bounds what the exports hold: one per caller and session, a
// lifetime from the last read, a number of builds at once per caller, and a total size.
export function createLogExports(deps: LogExportsDeps): LogExports {
  const maxStorageBytes = deps.maxStorageBytes ?? EXPORT_MAX_STORAGE_BYTES;

  const snapshots = new Map<string, Snapshot>();
  const snapshotsByKey = new Map<string, string>();
  const buildsByCaller = new Map<string, number>();

  let isPrepared = false;
  let keepQueue: Promise<void> = Promise.resolve();

  const prepareDirectory = async (): Promise<void> => {
    if (isPrepared) {
      return;
    }

    // A snapshot left by an earlier daemon is unreachable, since its cursor was signed with that
    // daemon's secret.
    await rm(deps.directory, { recursive: true, force: true });
    await mkdir(deps.directory, { recursive: true, mode: 0o700 });

    isPrepared = true;
  };

  const removeSnapshot = async (snapshot: Snapshot): Promise<void> => {
    snapshots.delete(snapshot.id);

    if (snapshotsByKey.get(snapshot.key) === snapshot.id) {
      snapshotsByKey.delete(snapshot.key);
    }

    await rm(snapshot.path, { force: true });
  };

  const sweepExpired = async (): Promise<void> => {
    const now = deps.clock.now();

    for (const snapshot of snapshots.values()) {
      if (now - snapshot.lastReadAtMs >= EXPORT_SNAPSHOT_TTL_MS) {
        await removeSnapshot(snapshot);
      }
    }
  };

  const countStoredBytes = (): number =>
    [...snapshots.values()].reduce((total, snapshot) => total + snapshot.size, 0);

  const startExport = async (request: ExportRequest, key: string): Promise<ExportChunk> => {
    const building = buildsByCaller.get(request.caller) ?? 0;

    if (building >= EXPORT_MAX_BUILDS_PER_CALLER) {
      throw new AtcError(
        'unsupported_operation',
        `${EXPORT_MAX_BUILDS_PER_CALLER} exports are already being built for this caller; try again when one finishes`,
        { problem: 'export_busy' },
      );
    }

    buildsByCaller.set(request.caller, building + 1);

    let archive: Uint8Array;

    try {
      archive = await request.readArchive();
    } finally {
      buildsByCaller.set(request.caller, (buildsByCaller.get(request.caller) ?? 1) - 1);
    }

    return keepSnapshot(request, key, archive);
  };

  const writeSnapshot = async (key: string, archive: Uint8Array): Promise<Snapshot> => {
    await sweepExpired();

    // The export this caller took of the session before stays readable until its replacement is
    // stored, unless the two together would pass the cap; then it goes first.
    const previous = snapshots.get(snapshotsByKey.get(key) ?? '');
    const isTight = countStoredBytes() + archive.length > maxStorageBytes;

    if (countStoredBytes() - (previous?.size ?? 0) + archive.length > maxStorageBytes) {
      throw new AtcError(
        'unsupported_operation',
        `the exports in progress hold too much to keep another ${archive.length} bytes; read or wait out the others first`,
        { problem: 'export_storage_full' },
      );
    }

    if (isTight && previous !== undefined) {
      await removeSnapshot(previous);
    }

    await prepareDirectory();

    const snapshot: Snapshot = {
      id: randomUUID(),
      key,
      path: join(deps.directory, `${randomUUID()}.tar.gz`),
      size: archive.length,
      lastReadAtMs: deps.clock.now(),
    };

    try {
      await Bun.write(snapshot.path, archive);
    } catch (error) {
      await rm(snapshot.path, { force: true });

      throw error;
    }

    snapshots.set(snapshot.id, snapshot);
    snapshotsByKey.set(key, snapshot.id);

    // A file that a failed removal leaves goes when the daemon next starts, so the failure never
    // takes the new snapshot with it.
    if (!isTight && previous !== undefined) {
      await removeSnapshot(previous).catch(() => {});
    }

    return snapshot;
  };

  // The checks and the registration of a snapshot run one at a time, so builds that finish
  // together cannot each pass the size check before either registers.
  const keepSnapshot = async (
    request: ExportRequest,
    key: string,
    archive: Uint8Array,
  ): Promise<ExportChunk> => {
    const earlier = keepQueue;
    const turn = Promise.withResolvers<void>();

    keepQueue = turn.promise;

    await earlier;

    // The first chunk is read within the turn: the next build of the same session replaces this
    // snapshot and removes its file.
    try {
      const snapshot = await writeSnapshot(key, archive);

      return await readSnapshot(snapshot, request, 0);
    } finally {
      turn.resolve();
    }
  };

  const readSnapshot = async (
    snapshot: Snapshot,
    request: ExportRequest,
    offset: number,
  ): Promise<ExportChunk> => {
    const end = Math.min(offset + EXPORT_CHUNK_BYTES, snapshot.size);

    const bytes = await Bun.file(snapshot.path).slice(offset, end).bytes();

    snapshot.lastReadAtMs = deps.clock.now();

    return {
      data: Buffer.from(bytes).toString('base64'),
      offset,
      size: snapshot.size,
      cursor:
        end >= snapshot.size
          ? null
          : buildLogCursor(deps.secret, {
              session: request.session,
              caller: request.caller,
              state: { kind: 'export', snapshot: snapshot.id, offset: end },
            }),
    };
  };

  return {
    readChunk: async (request) => {
      await sweepExpired();

      const key = `${request.caller}\u0000${request.session}`;

      if (request.cursor === null) {
        return startExport(request, key);
      }

      const payload = parseLogCursor(deps.secret, request.cursor);

      const snapshot =
        payload?.state.kind === 'export' ? snapshots.get(payload.state.snapshot) : undefined;

      if (
        payload === null ||
        payload.state.kind !== 'export' ||
        payload.session !== request.session ||
        payload.caller !== request.caller ||
        snapshot === undefined ||
        snapshot.key !== key ||
        payload.state.offset > snapshot.size
      ) {
        throw new AtcError(
          'bad_args',
          'the export cursor is not valid for this call; start the export again without a cursor',
        );
      }

      return readSnapshot(snapshot, request, payload.state.offset);
    },

    sweep: sweepExpired,

    dispose: () => {
      snapshots.clear();
      snapshotsByKey.clear();

      rmSync(deps.directory, { recursive: true, force: true });
    },
  };
}
