import { openBridgeLineSocket } from '@atc/protocol/session';
import type { Id, Seq, Storage } from '@earendil-works/pi-durable';
import { StorageRequestError } from '@earendil-works/pi-durable';
import { isRecord } from '@zgeoff/std';
import invariant from 'tiny-invariant';
import { z } from 'zod';
import { createFrameDecoder } from '../frames/create-frame-decoder';
import { encodeFrameParts } from '../frames/encode-frame-parts';
import type { StorageMethod } from '../storage/storage-methods';
import type { StorageHello, StorageRequest } from '../types';

export interface StorageClient {
  readonly storage: Storage;

  // Settles when the connection closes, from either side.
  readonly closed: Promise<void>;
}

class StorageRefusedError extends Error {
  constructor(reason: string) {
    super(`the daemon refused the storage connection: ${reason}`);

    this.name = 'StorageRefusedError';
  }
}

const HELLO_ANSWER_SCHEMA = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('pi-storage-welcome') }),
  z.object({ kind: z.literal('pi-storage-refused'), reason: z.string() }),
]);

const RESPONSE_SCHEMA = z.discriminatedUnion('ok', [
  z.object({ id: z.number(), ok: z.literal(true), value: z.unknown() }),
  z.object({ id: z.number(), ok: z.literal(false), name: z.string(), message: z.string() }),
]);

const RECEIPT_SCHEMA = z.tuple([z.number(), z.number()]);
const COMMIT_ANSWER_SCHEMA = z.object({ result: z.unknown(), receipts: z.array(RECEIPT_SCHEMA) });

type Answer<M extends StorageMethod> = Awaited<ReturnType<Storage[M]>>;

interface PendingCall {
  readonly resolve: (value: unknown) => void;
  readonly reject: (error: Error) => void;
}

// pi-durable's Storage over the session bridge: each call is a frame of its method name and its
// arguments, and its answer comes back in a frame. A lost connection rejects every call in flight,
// which pi-durable reads as an unknown outcome.
export async function openStorageClient(path: string, hello: StorageHello): Promise<StorageClient> {
  const decoder = createFrameDecoder();
  const welcome = Promise.withResolvers<void>();

  const pending = new Map<number, PendingCall>();

  let isWelcomed = false;
  let isClosed = false;
  let nextID = 0;

  const readResponse = (line: string): void => {
    const reading = decoder.readPart(line);

    if (reading.kind !== 'frame') {
      return;
    }

    const response = RESPONSE_SCHEMA.safeParse(reading.value);
    const call = response.success ? pending.get(response.data.id) : undefined;

    if (!response.success || call === undefined) {
      return;
    }

    pending.delete(response.data.id);

    if (response.data.ok) {
      call.resolve(response.data.value);
    } else {
      call.reject(rebuildError(response.data.name, response.data.message));
    }
  };

  const socket = await openBridgeLineSocket(path, (line) => {
    if (isWelcomed) {
      readResponse(line);

      return;
    }

    const answer = HELLO_ANSWER_SCHEMA.safeParse(parseJSON(line));

    if (answer.success && answer.data.kind === 'pi-storage-welcome') {
      isWelcomed = true;

      welcome.resolve();
    } else {
      const reason =
        answer.success && answer.data.kind === 'pi-storage-refused'
          ? answer.data.reason
          : 'an answer that is no storage answer';

      welcome.reject(new StorageRefusedError(reason));
    }
  });

  const failOnClose = async (): Promise<void> => {
    await socket.closed;

    isClosed = true;

    welcome.reject(new StorageRefusedError('the connection closed before its welcome'));

    for (const pendingCall of pending.values()) {
      pendingCall.reject(new Error('the storage connection closed'));
    }

    pending.clear();
  };

  void failOnClose();
  socket.writeLine(JSON.stringify(hello));

  await welcome.promise;

  const call = (method: StorageMethod, args: readonly unknown[]): Promise<unknown> => {
    if (isClosed) {
      return Promise.reject(new Error('the storage connection closed'));
    }

    nextID += 1;

    const id = nextID;
    const answered = Promise.withResolvers<unknown>();

    pending.set(id, { resolve: answered.resolve, reject: answered.reject });

    for (const part of encodeFrameParts(id, { id, method, args } satisfies StorageRequest)) {
      socket.writeLine(part);
    }

    return answered.promise;
  };

  const callTyped = async <M extends StorageMethod>(
    method: M,
    args: readonly unknown[],
  ): Promise<Answer<M>> => {
    const value = await call(method, args);

    trustAnswer<Answer<M>>(value);

    return value;
  };

  const storage: Storage = {
    commit: async (batches, receive) => {
      const committed = await call('commit', [batches]);

      const answer = COMMIT_ANSWER_SCHEMA.parse(committed);

      for (const [index, seq] of answer.receipts) {
        trustAnswer<Seq>(seq);
        receive(index, seq);
      }

      trustAnswer<Answer<'commit'>>(answer.result);

      return answer.result;
    },
    mintId: async <I extends Id<string>>(): Promise<I> => {
      const value = await call('mintId', []);

      trustAnswer<I>(value);

      return value;
    },
    conversation: (id) => callTyped('conversation', [id]),
    scanConversations: (query, limit, cursor) =>
      callTyped('scanConversations', [query, limit, cursor]),
    entry: (...args: readonly unknown[]) => callTyped('entry', args.slice(0, -1)),
    findLatestHeadMarker: (conversationId, atOrBefore) =>
      callTyped('findLatestHeadMarker', [conversationId, atOrBefore]),
    scanEntries: (query, limit, cursor) => callTyped('scanEntries', [query, limit, cursor]),
    task: (id) => callTyped('task', [id]),
    scanTasks: (query, limit, cursor) => callTyped('scanTasks', [query, limit, cursor]),
    submission: (id) => callTyped('submission', [id]),
    scanSubmissions: (query, limit, cursor) => callTyped('scanSubmissions', [query, limit, cursor]),
    submissionByRequest: (conversationId, requestId) =>
      callTyped('submissionByRequest', [conversationId, requestId]),
    findDocument: (address, at) => callTyped('findDocument', [address, at]),
    document: (id, at) => callTyped('document', [id, at]),
    scanDocuments: (query, limit, cursor) => callTyped('scanDocuments', [query, limit, cursor]),
    close: async () => {
      try {
        await call('close', []);
      } catch {
        // The daemon closed the connection first.
      }

      socket.end();
    },
  };

  return { storage, closed: socket.closed };
}

// A read error keeps its name, so pi-durable fails only that read.
function rebuildError(name: string, message: string): Error {
  if (name === 'StorageRequestError') {
    return new StorageRequestError(message);
  }

  const error = new Error(message);

  error.name = name;

  return error;
}

function parseJSON(line: string): unknown {
  try {
    const parsed: unknown = JSON.parse(line);

    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

// The daemon's store answers with values its own pi-durable built, and the hello's version check
// makes that the host's pi-durable too, so an answer has the type the method declares. An error
// travels as a failed answer, never as a value.
// oxlint-disable-next-line typescript/no-unnecessary-type-parameters -- T is the answer's type, which only the method names
function trustAnswer<T>(value: unknown): asserts value is T {
  invariant(!(value instanceof Error), 'a storage answer holds no error');
}
