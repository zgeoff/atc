import type { HarnessRelay } from '@atc/plugin-api';
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import type { Storage } from '@earendil-works/pi-durable';
import { z } from 'zod';
import { createFrameDecoder } from '../frames/create-frame-decoder';
import { encodeFrameParts } from '../frames/encode-frame-parts';
import { STORAGE_METHODS, isStorageMethod } from '../storage/storage-methods';
import type { StorageResponse } from '../types';

interface StorageConnection {
  readonly relay: HarnessRelay;
  readonly storage: Promise<Storage>;

  // Checked before each call runs, so a host whose turn ended reaches no store.
  readonly isCurrent: () => boolean;
}

const STORAGE_REQUEST_SCHEMA = z.object({
  id: z.number().int(),
  method: z.string(),
  args: z.array(z.unknown()),
});

// Serves the calls of one welcomed connection. An unknown method gets an error answer. A malformed
// line or a call from a turn that is no longer current closes the connection, and the host's calls
// in flight fail.
export function serveStorageConnection(connection: StorageConnection): void {
  const relay = connection.relay;
  const decoder = createFrameDecoder();
  let nextFrameID = 0;

  // The relay queues each line in order, so the parts of two frames never interleave. A host that
  // left gets no answer.
  const writeResponse = (response: StorageResponse): void => {
    nextFrameID += 1;

    for (const part of encodeFrameParts(nextFrameID, response)) {
      void writeLineQuietly(relay, part);
    }
  };

  relay.onLine((line) => {
    const reading = decoder.readPart(line);

    if (reading.kind === 'partial') {
      return;
    }

    const request =
      reading.kind === 'frame' ? STORAGE_REQUEST_SCHEMA.safeParse(reading.value) : null;

    if (request?.success !== true || !connection.isCurrent()) {
      relay.close();

      return;
    }

    const id = request.data.id;
    const method = request.data.method;

    if (!isStorageMethod(method)) {
      writeResponse({
        id,
        ok: false,
        name: 'StorageRequestError',
        message: `the store has no method '${method}'`,
      });

      return;
    }

    if (method === 'close') {
      writeResponse({ id, ok: true, value: undefined });

      relay.close();

      return;
    }

    void (async () => {
      try {
        const storage = await connection.storage;
        const value = await runStorageCall(storage, method, request.data.args);

        writeResponse({ id, ok: true, value });
      } catch (error) {
        writeResponse({
          id,
          ok: false,
          name: error instanceof Error ? error.name : 'Error',
          message: error instanceof Error ? error.message : String(error),
        });
      }
    })();
  });
}

async function writeLineQuietly(relay: HarnessRelay, line: string): Promise<void> {
  try {
    await relay.writeLine(line);
  } catch {
    // The connection closed first.
  }
}

async function runStorageCall(
  storage: Storage,
  method: Exclude<keyof typeof STORAGE_METHODS, 'close'>,
  args: readonly unknown[],
): Promise<unknown> {
  if (method === 'commit') {
    const receipts: [number, number][] = [];

    const result: unknown = await Reflect.apply(storage[method], storage, [
      args[0],
      (index: number, seq: number) => {
        receipts.push([index, seq]);
      },
      BACKGROUND_CONTEXT,
    ]);

    return { result, receipts };
  }

  const callArgs = STORAGE_METHODS[method] ? [...args, BACKGROUND_CONTEXT] : args;

  const value: unknown = await Reflect.apply(storage[method], storage, callArgs);

  return value;
}
