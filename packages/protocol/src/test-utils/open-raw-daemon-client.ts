import { isRecord } from '@atc/core';
import type { CallContext } from '@atcx/client/connection';
import { AtcError, CONTRACT_MAJOR, PROTOCOL_V } from '@atcx/contract/light';
import { createORPCClient } from '@orpc/client';
import { RPCLinkCodec, StandardLink } from '@orpc/client/standard';
import { ClientPeer, decodePeerMessage, isServerPeerSendMessage } from '@standard-server/peer';
import { ignoreRejection } from '@zgeoff/std';
import type { SocketHandler } from 'bun';
import { createActor } from 'xstate';
import type { Actor } from 'xstate';
import type { DaemonClient, DaemonProcedures } from '../client/daemon-client';
import { createLineDecoder } from '../wire/create-line-decoder';
import type { LineDecoder } from '../wire/create-line-decoder';
import { createOutboundQueue } from '../wire/create-outbound-queue';
import type { OutboundQueue } from '../wire/create-outbound-queue';
import { PRINCIPAL_HEADERS } from '../wire/principal-headers';
import { CLIENT_MACHINE } from './raw-client/client-machine';
import { findMissingFeature } from './raw-client/find-missing-feature';
import { toRawAtcError } from './raw-client/to-raw-atc-error';

const QUEUE_BYTES = 8 * 1024 * 1024;

export async function openRawDaemonClient(
  address: string | { readonly hostname: string; readonly port: number },
): Promise<DaemonClient> {
  const conn = createClientConnection();
  const client = buildDaemonClient(conn);
  const handlers = buildSocketHandlers(conn, client);

  try {
    const socket =
      typeof address === 'string'
        ? await Bun.connect({ unix: address, socket: handlers })
        : await Bun.connect({ hostname: address.hostname, port: address.port, socket: handlers });

    conn.socket = socket;
    conn.queue = createOutboundQueue(socket, QUEUE_BYTES);
  } catch (error) {
    conn.actor.stop();
    throw error;
  }

  return client;
}

interface ClientConnection {
  readonly actor: Actor<typeof CLIENT_MACHINE>;
  readonly lines: LineDecoder;
  readonly peer: ClientPeer;
  readonly link: StandardLink<CallContext>;
  readonly procedures: DaemonProcedures;
  queue: OutboundQueue | null;
  socket: { readonly end: () => void } | null;
  events: AbortController | null;

  inbound: Promise<void>;

  // The features the hello answer listed; null until a hello is answered.
  features: readonly string[] | null;

  findDefaultPrincipal: () => string | null;
}

function createClientConnection(): ClientConnection {
  const peer = new ClientPeer((message) =>
    message.binary !== undefined || conn.queue?.send(`${JSON.stringify(message)}\n`) === false
      ? Promise.reject(new AtcError('internal', 'outbound queue full'))
      : Promise.resolve(),
  );

  const link = new StandardLink<CallContext>(
    new RPCLinkCodec<CallContext>({
      url: '/',
      headers: (options) =>
        buildPrincipalHeaders({
          ...options.context,
          as: options.context.as ?? conn.findDefaultPrincipal() ?? undefined,
        }),
    }),
    {
      send: async (request) => {
        requireOpenConnection(conn);

        const response = await peer.request(request);

        return response;
      },
    },
    {
      interceptors: [
        async (options) => {
          const missing =
            conn.features === null
              ? null
              : findMissingFeature(options.path.join('.'), options.input, conn.features);

          if (missing !== null) {
            throw new AtcError(
              'feature_missing',
              `${options.path.join('.')} input ${missing.field} needs the daemon feature ${missing.feature}; restart the daemon on a newer atc`,
            );
          }

          try {
            return await options.next();
          } catch (error) {
            throw toRawAtcError(error);
          }
        },
      ],
    },
  );

  const conn: ClientConnection = {
    actor: createActor(CLIENT_MACHINE).start(),
    lines: createLineDecoder(),
    peer,
    link,
    procedures: createORPCClient<DaemonProcedures>(link),
    queue: null,
    socket: null,
    events: null,
    inbound: Promise.resolve(),
    features: null,
    findDefaultPrincipal: () => null,
  };

  return conn;
}

function buildPrincipalHeaders(context: CallContext): Record<string, string> {
  return {
    ...(context.as === undefined ? {} : { [PRINCIPAL_HEADERS.as]: context.as }),
    ...(context.as === undefined || context.asName === undefined
      ? {}
      : { [PRINCIPAL_HEADERS.asName]: context.asName }),
  };
}

function requireOpenConnection(conn: ClientConnection): void {
  const closedReason = conn.actor.getSnapshot().context.closedReason;

  if (closedReason !== null) {
    throw new AtcError('internal', closedReason);
  }
}

function buildDaemonClient(conn: ClientConnection): DaemonClient {
  const client: DaemonClient = {
    onEvent: () => {},
    onClose: () => {},
    onAnswer: () => {},
    principal: undefined,

    // This client speaks the wire by hand, so it holds no connection layer to hand out.
    get connection(): never {
      throw new AtcError('internal', 'the raw test client has no connection layer');
    },
    procedures: conn.procedures,
    isClosed: () => isClientClosed(conn),

    sendHello: (build, options = {}) =>
      sendClientRequest(conn, client, {
        method: 'daemon.hello',
        params: {
          client: build,
          auth:
            options.token === undefined
              ? { scheme: 'none' }
              : { scheme: 'bearer', token: options.token },
          ...(options.session === undefined ? {} : { session: options.session }),
          ...(options.principal === undefined ? {} : { principal: options.principal }),
          ...(options.viewer === undefined ? {} : { viewer: options.viewer }),
        },
      }),
    sendRequest: (method, params, as, asName) =>
      sendClientRequest(conn, client, { method, params, as, asName }),
    stop: () => {
      conn.socket?.end();
      drainPending(conn, 'client closed');
    },
  };

  conn.findDefaultPrincipal = () => client.principal ?? null;

  return client;
}

function isClientClosed(conn: ClientConnection): boolean {
  return conn.actor.getSnapshot().matches('closed');
}

interface SendClientRequestOptions {
  readonly method: string;
  readonly params?: Readonly<Record<string, unknown>> | undefined;
  readonly as?: string | undefined;
  readonly asName?: string | undefined;
}

async function sendClientRequest(
  conn: ClientConnection,
  client: DaemonClient,
  request: SendClientRequestOptions,
): Promise<Readonly<Record<string, unknown>>> {
  const method = request.method;
  const hello = method === 'daemon.hello';
  const principal = request.as ?? client.principal;

  const context = {
    as: principal,
    asName: principal === undefined ? undefined : request.asName,
  };

  const params = hello
    ? { protocol: PROTOCOL_V, major: CONTRACT_MAJOR, ...request.params }
    : (request.params ?? {});

  const answer: unknown = await conn.link.call(method.split('.'), params, { context });

  const ok = isRecord(answer) ? answer : {};

  if (hello) {
    const features = ok['features'];

    conn.features = Array.isArray(features)
      ? features.filter((feature) => typeof feature === 'string')
      : [];
  }

  try {
    client.onAnswer(method, ok);
  } catch (error) {
    throw new AtcError('internal', String(error));
  }

  if (hello) {
    startClientEvents(conn, client, principal ?? findHelloPrincipal(params));
  }

  return ok;
}

function startClientEvents(
  conn: ClientConnection,
  client: DaemonClient,
  principal: string | undefined,
): void {
  if (!conn.actor.getSnapshot().can({ type: 'SUBSCRIBE' })) {
    return;
  }

  conn.actor.send({ type: 'SUBSCRIBE' });

  const controller = new AbortController();

  conn.events = controller;

  ignoreRejection(
    readClientEvents(conn, client, controller.signal, principal),
    'a failed event stream ends the socket, which the client reports as closed',
  );
}

async function readClientEvents(
  conn: ClientConnection,
  client: DaemonClient,
  signal: AbortSignal,
  principal: string | undefined,
): Promise<void> {
  let failure = 'the daemon ended the event subscription';

  try {
    const stream = await conn.procedures.events.subscribe(
      {},
      { signal, context: { as: principal } },
    );

    for await (const event of stream) {
      client.onEvent(event);
    }
  } catch (error) {
    failure = `the event subscription failed: ${error instanceof Error ? error.message : String(error)}`;
  }

  if (signal.aborted || isClientClosed(conn)) {
    return;
  }

  drainPending(conn, failure);
  conn.socket?.end();
}

function drainPending(conn: ClientConnection, reason: string): void {
  sendClose(conn, reason);
  conn.events?.abort();

  ignoreRejection(
    conn.peer.close(new AtcError('internal', reason)),
    'the peer hands the failure to each request that still waits',
  );
}

function sendClose(conn: ClientConnection, reason: string): void {
  if (!isClientClosed(conn)) {
    conn.actor.send({ type: 'CLOSE', reason });
  }
}

function findHelloPrincipal(params: Readonly<Record<string, unknown>>): string | undefined {
  const principal = params['principal'];

  return typeof principal === 'string' ? principal : undefined;
}

function buildSocketHandlers(conn: ClientConnection, client: DaemonClient): SocketHandler {
  return {
    data(_s, buf) {
      applyChunk(conn, buf);
    },
    drain() {
      conn.queue?.drain();
    },
    close() {
      sendClose(conn, 'connection closed');

      ignoreRejection(
        (async () => {
          await conn.inbound;

          drainPending(conn, 'connection closed');

          try {
            client.onClose();
          } catch (error) {
            console.error(`atc: the daemon client's close handler failed: ${String(error)}`);
          }
        })(),
        '`inbound` settles each line it applies and never rejects',
      );
    },
    error() {},
  };
}

function applyChunk(conn: ClientConnection, buf: Uint8Array): void {
  for (const line of conn.lines.splitChunk(buf)) {
    conn.inbound = applyLineAfter(conn, conn.inbound, line);
  }
}

async function applyLineAfter(
  conn: ClientConnection,
  previous: Promise<void>,
  line: string,
): Promise<void> {
  await previous;

  const decoded = decodePeerMessage(line);

  if (!decoded.matched || !isServerPeerSendMessage(decoded.message)) {
    conn.socket?.end();

    return;
  }

  try {
    await conn.peer.message(decoded.message);
  } catch {
    conn.socket?.end();
  }
}
