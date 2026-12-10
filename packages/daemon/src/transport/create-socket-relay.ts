import type { HarnessRelay } from '@atc/plugin-api';
import invariant from 'tiny-invariant';

// The part of an accepted socket the relay writes to and ends.
interface RelaySocket {
  readonly write: (data: Uint8Array) => number;
  readonly end: () => void;
}

export interface SocketRelay {
  readonly relay: HarnessRelay;

  // The server's socket handlers call these.
  readonly readLine: (line: string) => void;
  readonly drain: () => void;
  readonly end: () => void;
  readonly close: () => void;
}

interface PendingWrite {
  bytes: Uint8Array;
  readonly settle: { readonly resolve: () => void; readonly reject: (error: Error) => void };
}

const encoder = new TextEncoder();

// A socket takes only the bytes its buffer has room for on each write, so each line waits in order
// until the socket drains, and its promise settles once the last byte is taken.
export function createSocketRelay(socket: RelaySocket): SocketRelay {
  const lineListeners: ((line: string) => void)[] = [];
  const closeListeners: (() => void)[] = [];
  const endListeners: (() => void)[] = [];
  const pending: PendingWrite[] = [];
  let isClosed = false;

  const flush = (): void => {
    while (pending.length > 0) {
      const [write] = pending;

      invariant(write);

      const taken = socket.write(write.bytes);

      if (taken < write.bytes.length) {
        write.bytes = write.bytes.subarray(Math.max(taken, 0));

        return;
      }

      pending.shift();
      write.settle.resolve();
    }
  };

  const close = (): void => {
    if (isClosed) {
      return;
    }

    isClosed = true;

    for (const write of pending.splice(0)) {
      write.settle.reject(new Error('the relay closed before the line was written'));
    }

    for (const listener of closeListeners) {
      listener();
    }
  };

  return {
    relay: {
      onLine: (listener) => {
        lineListeners.push(listener);
      },
      onClose: (listener) => {
        closeListeners.push(listener);
      },
      onEnd: (listener) => {
        endListeners.push(listener);
      },
      writeLine: (line) => {
        if (isClosed) {
          return Promise.reject(new Error('the relay is closed'));
        }

        const settle = Promise.withResolvers<void>();

        pending.push({ bytes: encoder.encode(`${line}\n`), settle });

        if (pending.length === 1) {
          flush();
        }

        return settle.promise;
      },
      close: () => {
        socket.end();

        close();
      },
    },

    readLine: (line) => {
      for (const listener of lineListeners) {
        listener(line);
      }
    },

    drain: flush,

    end: () => {
      for (const listener of endListeners) {
        listener();
      }
    },

    close,
  };
}
