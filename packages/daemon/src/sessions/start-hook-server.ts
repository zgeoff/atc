import { unlinkSync } from 'node:fs';
import { socketPath } from '@atc/config';
import type { HarnessRelay } from '@atc/plugin-api';
import type { HookEvent } from '@atc/protocol/session';
import { createLineDecoder } from '@atc/protocol/wire';
import type { LineDecoder } from '@atc/protocol/wire';
import { match } from 'ts-pattern';
import { createSocketRelay } from '../transport/create-socket-relay';
import type { SocketRelay } from '../transport/create-socket-relay';
import { parseHookLine } from '../transport/parse-hook-line';
import { withOwnerOnlySocket } from '../transport/with-owner-only-socket';

// Takes a connection whose first line it serves, such as a session store's hello; false leaves the
// connection to the hook reporters.
export type RouteConnection = (firstLine: string, relay: HarnessRelay) => boolean;

interface HookConnection {
  readonly lines: LineDecoder;
  readonly relay: SocketRelay;
  route: 'unrouted' | 'hooks' | 'relay';
}

export function startHookServer(
  onEvent: (hookEvent: HookEvent) => void,
  path: string = socketPath,
  routeConnection: RouteConnection = () => false,
) {
  try {
    unlinkSync(path);
  } catch {}

  const readHookLine = (line: string): void => {
    const event = parseHookLine(line);

    if (event !== null) {
      onEvent(event);
    }
  };

  const readLine = (connection: HookConnection, line: string): void => {
    match(connection.route)
      .with('unrouted', () => {
        if (routeConnection(line, connection.relay.relay)) {
          connection.route = 'relay';
        } else {
          connection.route = 'hooks';

          readHookLine(line);
        }
      })
      .with('relay', () => {
        connection.relay.readLine(line);
      })
      .with('hooks', () => {
        readHookLine(line);
      })
      .exhaustive();
  };

  return withOwnerOnlySocket(path, () =>
    Bun.listen<HookConnection>({
      unix: path,
      socket: {
        data(socket, buf) {
          for (const line of socket.data.lines.splitChunk(buf)) {
            readLine(socket.data, line);
          }
        },
        open(socket) {
          socket.data = {
            lines: createLineDecoder(),
            relay: createSocketRelay({
              write: (data) => socket.write(data),
              end: () => {
                socket.end();
              },
            }),
            route: 'unrouted',
          };
        },
        drain(socket) {
          socket.data.relay.drain();
        },
        end(socket) {
          socket.data.relay.end();
        },
        close(socket) {
          socket.data.relay.close();
        },
        error() {},
      },
    }),
  );
}
