import { createServer } from 'node:net';
import type { Socket } from 'node:net';
import type { CurrentTurns, HarnessRelay, SessionStore } from '@atc/plugin-api';

interface StubStorageBridge {
  // Closes every connection the bridge took, as a lost bridge would.
  readonly dropConnections: () => void;
  readonly stop: () => Promise<void>;
}

// A Unix socket that hands each connection to the store by its first line, as the daemon's
// reporter socket does; node:net buffers what a slow reader hasn't taken.
export async function startStubStorageBridge(
  path: string,
  store: SessionStore,
  turns: CurrentTurns,
): Promise<StubStorageBridge> {
  const sockets = new Set<Socket>();

  const server = createServer((socket) => {
    sockets.add(socket);

    const relay = buildSocketRelay(socket);
    let buffered = '';
    let isRouted = false;

    socket.setEncoding('utf8');

    socket.on('data', (chunk: string) => {
      buffered += chunk;

      const lines = buffered.split('\n');

      buffered = lines.pop() ?? '';

      for (const line of lines) {
        if (isRouted) {
          relay.readLine(line);
        } else {
          isRouted = true;

          if (!store.openConnection(line, relay.relay, turns)) {
            socket.destroy();
          }
        }
      }
    });

    socket.on('close', () => {
      sockets.delete(socket);
      relay.close();
    });

    socket.on('error', () => {});
  });

  const listening = Promise.withResolvers<void>();

  server.listen(path, () => {
    listening.resolve();
  });

  await listening.promise;

  return {
    dropConnections: () => {
      for (const socket of sockets) {
        socket.destroy();
      }
    },
    stop: async () => {
      for (const socket of sockets) {
        socket.destroy();
      }

      const closed = Promise.withResolvers<void>();

      server.close(() => {
        closed.resolve();
      });

      await closed.promise;
    },
  };
}

function buildSocketRelay(socket: Socket) {
  const lineListeners: ((line: string) => void)[] = [];
  const closeListeners: (() => void)[] = [];
  let isClosed = false;

  const relay: HarnessRelay = {
    onLine: (listener) => {
      lineListeners.push(listener);
    },
    onClose: (listener) => {
      closeListeners.push(listener);
    },
    onEnd: () => {},
    writeLine: (line) => {
      if (isClosed) {
        return Promise.reject(new Error('the relay is closed'));
      }

      socket.write(`${line}\n`);

      return Promise.resolve();
    },
    close: () => {
      socket.destroy();
    },
  };

  return {
    relay,
    readLine: (line: string) => {
      for (const listener of lineListeners) {
        listener(line);
      }
    },
    close: () => {
      if (isClosed) {
        return;
      }

      isClosed = true;

      for (const listener of closeListeners) {
        listener();
      }
    },
  };
}
