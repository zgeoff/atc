import { randomBytes } from 'node:crypto';
import { realpathSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import type { Server, Socket } from 'node:net';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { ignoreRejection } from '@zgeoff/std';
import { match } from 'ts-pattern';
import { z } from 'zod';
import type {
  GuestContext,
  GuestListener,
  GuestRefusal,
  GuestSocket,
  GuestSocketHandler,
} from './types';

// impd closes a relay with 1000 once both sides sent their end, and with 4000 when either side
// went away first.
const CLOSE_DONE = 1000;
const CLOSE_LOST = 4000;

const TUNNEL_MESSAGE_SCHEMA = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('listen'),
    name: z.string(),
    network: z.enum(['unix', 'tcp']),
    path: z.string().nullable().optional(),
  }),
  z.object({
    type: z.literal('accept'),
    name: z.string(),
    listener: z.string(),
    connection: z.int().positive(),
  }),
  z.object({ type: z.literal('open'), name: z.string() }),
  z.object({ type: z.literal('eof') }),
  z.object({ type: z.literal('ack'), bytes: z.int().positive() }),
]);

type TunnelMessage = z.infer<typeof TUNNEL_MESSAGE_SCHEMA>;

type TunnelListen = Extract<TunnelMessage, { type: 'listen' }>;

type TunnelAccept = Extract<TunnelMessage, { type: 'accept' }>;

interface GuestRelay {
  readonly start: () => void;
  readonly write: (data: Uint8Array) => void;
  readonly takeAck: (bytes: number) => void;
  readonly end: () => void;
}

// Answers one tunnel socket as impd would: a listen for a unix path under the guest root, or the
// relay of one connection to such a listener.
export function createGuestTunnel(socket: GuestSocket, context: GuestContext): GuestSocketHandler {
  const state: {
    phase: 'waiting' | 'opening' | 'listening' | 'relaying' | 'closed';
    stop: () => void;
    relay: GuestRelay | null;
  } = { phase: 'waiting', stop: () => {}, relay: null };

  const sendText = (message: Record<string, unknown>): void => {
    if (state.phase !== 'closed') {
      socket.send(JSON.stringify(message));
    }
  };

  const close = (code: number, reason: string): void => {
    if (state.phase === 'closed') {
      return;
    }

    state.phase = 'closed';

    state.stop();
    socket.close(code, reason);
  };

  // impd ends a listener and a relay with the lost code when it loses the imp.
  const stopLost = (): void => {
    close(CLOSE_LOST, 'lost');
  };

  const refuse = (refusal: GuestRefusal): void => {
    sendText({
      type: 'error',
      message: refusal.message,
      ...(refusal.code === null ? {} : { code: refusal.code }),
    });

    close(1000, 'tunnel failed');
  };

  const startListener = async (listen: TunnelListen): Promise<void> => {
    const admission = await context.admit(listen.name, socket.data.token, { wake: false });

    if (admission.kind === 'refused') {
      refuse(admission.refusal);

      return;
    }

    const imp = admission.imp;

    // Resolved after the admission's wait, so the folders it checks are the ones the bind uses.
    const path = resolveGuestPath(context.guestRoot, listen);

    if (path === null) {
      refuse({
        code: 'LISTEN_FAILED',
        message: `the stand-in guest listens only on a unix path under ${context.guestRoot}`,
      });

      return;
    }

    const listener = await tryListen(path);

    if (listener instanceof Error) {
      refuse({ code: 'LISTEN_FAILED', message: `listen on ${path}: ${listener.message}` });

      return;
    }

    const id = randomBytes(8).toString('hex');

    const waiting = new Map<number, Socket>();

    const counter = { next: 0 };

    listener.on('connection', (connection) => {
      counter.next += 1;

      const connectionID = counter.next;

      waiting.set(connectionID, connection);

      connection.on('close', () => {
        waiting.delete(connectionID);
      });

      sendText({ type: 'connection', id: connectionID });
    });

    const entry: GuestListener = {
      imp,
      take: (connection) => {
        const held = waiting.get(connection);

        waiting.delete(connection);

        return held;
      },
    };

    state.stop = () => {
      context.listeners.delete(id);
      imp.stops.delete(stopLost);
      listener.close();

      for (const held of waiting.values()) {
        held.destroy();
      }

      removeSocketFile(path);
    };

    // The socket, the imp or the guest can go while the listen binds.
    if (state.phase === 'closed') {
      state.stop();

      return;
    }

    if (!context.isHeld(imp)) {
      state.stop();

      refuse({ code: 'NOT_FOUND', message: `imp ${listen.name} is gone` });

      return;
    }

    context.listeners.set(id, entry);
    imp.stops.add(stopLost);

    state.phase = 'listening';

    sendText({ type: 'listening', listener: id, path, port: null });
  };

  const startRelay = async (accept: TunnelAccept): Promise<void> => {
    const admission = await context.admit(accept.name, socket.data.token, { wake: false });

    if (admission.kind === 'refused') {
      refuse(admission.refusal);

      return;
    }

    const imp = admission.imp;
    const listener = context.listeners.get(accept.listener);
    const connection = listener?.imp === imp ? listener.take(accept.connection) : undefined;

    if (connection === undefined) {
      refuse({
        code: 'NOT_FOUND',
        message: `no reverse forward ${accept.listener} of yours on ${accept.name}`,
      });

      return;
    }

    if (state.phase === 'closed') {
      connection.destroy();

      return;
    }

    const relay = openGuestRelay(connection, {
      send: (data) => {
        if (state.phase !== 'closed') {
          socket.send(data);
        }
      },
      sendText,
      close: (isDone) => {
        const code = isDone ? CLOSE_DONE : CLOSE_LOST;
        const reason = isDone ? 'done' : 'lost';

        close(code, reason);
      },
    });

    state.relay = relay;

    state.stop = () => {
      imp.stops.delete(stopLost);
      connection.destroy();
    };

    imp.stops.add(stopLost);

    state.phase = 'relaying';

    sendText({ type: 'opened' });

    relay.start();
  };

  const start = (message: TunnelMessage): void => {
    state.phase = 'opening';

    match(message)
      .with({ type: 'listen', network: 'unix' }, (listen) => {
        ignoreRejection(
          tryStart(() => startListener(listen)),
          'a failed listen answers with it',
        );
      })
      .with({ type: 'listen' }, () => {
        refuse({ code: 'LISTEN_FAILED', message: 'the stand-in guest listens on no tcp port' });
      })
      .with({ type: 'accept' }, (accept) => {
        ignoreRejection(
          tryStart(() => startRelay(accept)),
          'a failed relay answers with it',
        );
      })
      .with({ type: 'open' }, () => {
        refuse({ code: 'PRECONDITION_FAILED', message: 'the stand-in guest dials no port' });
      })
      .with({ type: 'eof' }, { type: 'ack' }, () => {
        close(1002, 'the first message must be a listen, an accept or an open');
      })
      .exhaustive();
  };

  const tryStart = async (run: () => Promise<void>): Promise<void> => {
    try {
      await run();
    } catch (error) {
      refuse({ code: null, message: error instanceof Error ? error.message : String(error) });
    }
  };

  return {
    onMessage: (message) => {
      const relay = state.relay;

      if (typeof message !== 'string') {
        if (relay === null) {
          close(1002, 'data outside an open tunnel');
        } else {
          relay.write(message);
        }

        return;
      }

      const parsed = parseTunnelMessage(message);

      if (parsed === null) {
        close(1002, 'bad message');

        return;
      }

      if (state.phase === 'waiting') {
        start(parsed);

        return;
      }

      match(parsed)
        .with({ type: 'ack' }, (ack) => {
          relay?.takeAck(ack.bytes);
        })
        .with({ type: 'eof' }, () => {
          relay?.end();
        })
        .with({ type: 'listen' }, { type: 'accept' }, { type: 'open' }, (late) => {
          close(1002, `${late.type} after the start`);
        })
        .exhaustive();
    },

    onDrain: () => {},

    onClose: () => {
      const wasOpen = state.phase !== 'closed';

      state.phase = 'closed';

      if (wasOpen) {
        state.stop();
      }
    },
  };
}

// A symlink in the path's folders can lead out of the guest root, so the check reads the real
// folder the socket would go in.
function resolveGuestPath(guestRoot: string, listen: TunnelListen): string | null {
  if (typeof listen.path !== 'string' || !isAbsolute(listen.path)) {
    return null;
  }

  const path = resolve(listen.path);

  try {
    const folder = realpathSync(dirname(path));
    const inside = relative(realpathSync(guestRoot), join(folder, basename(path)));

    return inside === '' || inside === '..' || inside.startsWith(`..${sep}`) || isAbsolute(inside)
      ? null
      : path;
  } catch {
    return null;
  }
}

// A connection waits paused until the client accepts it, so none of its bytes go before then.
function tryListen(path: string): Promise<Server | Error> {
  const server = createServer({ allowHalfOpen: true, pauseOnConnect: true });
  const listening = Promise.withResolvers<Server | Error>();

  server.once('error', (error) => {
    listening.resolve(error);
  });

  server.listen(path, () => {
    listening.resolve(server);
  });

  return listening.promise;
}

function removeSocketFile(path: string): void {
  try {
    rmSync(path, { force: true });
  } catch {
    // The listener is closed either way, and a leftover file holds no connection.
  }
}

// impd's tunnel limits: a frame holds at most this many bytes, and a side sends no more while the
// other has this many bytes unacknowledged.
const MAX_FRAME_BYTES = 65_536;
const WINDOW_BYTES = 1_048_576;

interface RelayPeer {
  readonly send: (data: Uint8Array) => void;
  readonly sendText: (message: Record<string, unknown>) => void;
  readonly close: (isDone: boolean) => void;
}

// Carries one guest connection's bytes both ways. Each side sends no more while the other holds a
// window of its bytes unacknowledged, so a slow reader on either side holds the writer back.
function openGuestRelay(connection: Socket, peer: RelayPeer): GuestRelay {
  const state = { unacked: 0, guestEof: false, peerEof: false };

  connection.on('data', (chunk: Buffer) => {
    for (let at = 0; at < chunk.byteLength; at += MAX_FRAME_BYTES) {
      const frame = chunk.subarray(at, at + MAX_FRAME_BYTES);

      state.unacked += frame.byteLength;

      peer.send(new Uint8Array(frame));
    }

    if (state.unacked > WINDOW_BYTES) {
      connection.pause();
    }
  });

  connection.on('end', () => {
    state.guestEof = true;

    peer.sendText({ type: 'eof' });
  });

  connection.on('close', () => {
    peer.close(state.guestEof && state.peerEof);
  });

  connection.on('error', () => {
    // Its close follows, and ends the relay as lost.
  });

  return {
    start: () => {
      connection.resume();
    },
    write: (data) => {
      connection.write(data, () => {
        peer.sendText({ type: 'ack', bytes: data.byteLength });
      });
    },
    takeAck: (bytes) => {
      state.unacked -= bytes;

      if (state.unacked <= WINDOW_BYTES) {
        connection.resume();
      }
    },
    end: () => {
      state.peerEof = true;

      connection.end();
    },
  };
}

function parseTunnelMessage(text: string): TunnelMessage | null {
  try {
    const parsed = TUNNEL_MESSAGE_SCHEMA.safeParse(JSON.parse(text));

    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}
