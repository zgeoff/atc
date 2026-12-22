import { ignoreRejection } from '@zgeoff/std';
import { registerTestCleanup } from '@zgeoff/testing';
import type { Socket } from 'bun';

interface StubStallingProxy {
  readonly port: number;

  readonly stall: () => void;

  readonly countDroppedBytes: () => number;

  readonly countClosedClients: () => number;

  readonly stop: () => void;
}

interface ProxiedEnd {
  socket: Socket<unknown> | null;
  readonly unwritten: Uint8Array[];
}

interface ProxiedConnection {
  readonly client: ProxiedEnd;
  readonly upstream: ProxiedEnd;
}

export function startStubStallingProxy(targetPort: number): StubStallingProxy {
  const state = { stalled: false, droppedBytes: 0, closedClients: 0 };

  const connections = new Set<ProxiedConnection>();

  const forward = (destination: ProxiedEnd, bytes: Uint8Array): void => {
    if (state.stalled) {
      state.droppedBytes += bytes.byteLength;

      return;
    }

    destination.unwritten.push(new Uint8Array(bytes));

    writeUnwritten(destination);
  };

  const connectUpstream = async (
    client: Socket<ProxiedConnection>,
    connection: ProxiedConnection,
  ): Promise<void> => {
    try {
      await Bun.connect({
        hostname: '127.0.0.1',
        port: targetPort,
        socket: {
          open: (upstream) => {
            connection.upstream.socket = upstream;

            writeUnwritten(connection.upstream);
          },
          data: (_upstream, bytes) => {
            forward(connection.client, bytes);
          },
          drain: () => {
            writeUnwritten(connection.upstream);
          },
          close: () => {
            if (!state.stalled) {
              client.end();
            }
          },
        },
      });
    } catch {
      // A target that refuses the connection resets the client's, as a
      // refused port does to a direct connection.
      client.terminate();
    }
  };

  const server = Bun.listen<ProxiedConnection>({
    hostname: '127.0.0.1',
    port: 0,
    socket: {
      open: (client) => {
        const connection: ProxiedConnection = {
          client: { socket: client, unwritten: [] },
          upstream: { socket: null, unwritten: [] },
        };

        client.data = connection;

        connections.add(connection);

        ignoreRejection(
          connectUpstream(client, connection),
          'a client whose upstream does not open sees its own request fail',
        );
      },
      data: (client, bytes) => {
        forward(client.data.upstream, bytes);
      },
      drain: (client) => {
        writeUnwritten(client.data.client);
      },
      close: (client) => {
        state.closedClients += 1;

        if (!state.stalled) {
          client.data.upstream.socket?.end();
        }
      },
    },
  });

  const stop = registerTestCleanup(() => {
    for (const connection of connections) {
      connection.upstream.socket?.end();
      connection.client.socket?.end();
    }

    server.stop(true);
  });

  return {
    port: server.port,
    stall: () => {
      state.stalled = true;
    },
    countDroppedBytes: () => state.droppedBytes,
    countClosedClients: () => state.closedClients,
    stop,
  };
}

// A socket's write takes only what its buffer holds, so the rest waits for
// its drain.
function writeUnwritten(end: ProxiedEnd): void {
  const socket = end.socket;

  if (socket === null) {
    return;
  }

  for (let head = end.unwritten.shift(); head !== undefined; head = end.unwritten.shift()) {
    const written = Math.max(0, socket.write(head));

    if (written < head.byteLength) {
      end.unwritten.unshift(head.subarray(written));

      return;
    }
  }
}
