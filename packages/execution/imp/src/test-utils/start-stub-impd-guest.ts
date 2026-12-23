import { mkdirSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createImpClient } from '@impz/client';
import { TEST_TOKEN } from '@impz/testing';
import { isRecord, systemClock, waitUntil } from '@zgeoff/std';
import { registerTestCleanup } from '@zgeoff/testing';
import type { Server } from 'bun';
import { match } from 'ts-pattern';
import { createGuestExec } from './impd-guest/create-guest-exec';
import { createGuestTunnel } from './impd-guest/create-guest-tunnel';
import { probeGroupAlive } from './impd-guest/probe-group-alive';
import type {
  GuestAdmission,
  GuestContext,
  GuestImp,
  GuestListener,
  GuestRefusal,
  GuestSocket,
  GuestSocketData,
} from './impd-guest/types';

interface StubImpdGuestOptions {
  // The test impd's url.
  readonly upstreamUrl: string;

  // Each imp's HOME is <guestRoot>/<imp name>/home, and a reverse forward listens only under it.
  readonly guestRoot: string;

  // True under bun test. A plain process, such as a verify launcher, passes false and calls stop.
  readonly registerCleanup?: boolean;
}

export interface StubImpdGuest {
  // An ImpPort, an imp target's config and every caller dial this, never the test impd's url.
  readonly url: string;
  readonly stop: () => Promise<void>;
}

// The PATH a guest process runs with when its message sets none: a guest's own, never the
// launcher's.
const GUEST_PATH = '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin';

// impd takes no WebSocket message over its own limit, and atc sends its stdin in pieces of 1 MiB.
const MAX_PAYLOAD_BYTES = 2 * 1024 * 1024;
const GROUP_EXIT_WAIT_MS = 5000;
const GROUP_EXIT_POLL_MS = 20;

// The answer impd gives a token it doesn't know, and the one the guest gives the public test token.
const UNAUTHORIZED_BODY = JSON.stringify({ error: 'unauthorized' });

// impd's answer for an imp whose agent has no read-only files. The guest has no read-only
// storage, so the provider writes its record into the guest folder instead.
const AGENT_OUTDATED_BODY = JSON.stringify({
  json: {
    defined: true,
    code: 'AGENT_OUTDATED',
    message:
      "AGENT_OUTDATED: the imp's agent has no read-only files yet; stop and start the imp to update it",
  },
});

const STOPPED_REFUSAL: GuestRefusal = { code: null, message: 'the stand-in guest stopped' };

interface FoundImp {
  readonly id: string;
  readonly name: string;
  readonly project?: string | undefined;
}

// Stands in for the VM behind a test impd: an exec runs as a local process with no terminal, and
// a unix reverse forward listens on a local unix socket. Every other request goes to the test impd
// unchanged.
export function startStubImpdGuest(options: StubImpdGuestOptions): StubImpdGuest {
  const guestRoot = resolve(options.guestRoot);

  mkdirSync(guestRoot, { recursive: true, mode: 0o700 });

  const imps = new Map<string, GuestImp>();
  const listeners = new Map<string, GuestListener>();
  const sockets = new Set<GuestSocket>();

  // A destroyed imp's ID never comes back, so an admission whose read raced the destroy holds
  // nothing for it.
  const destroyedIDs = new Set<string>();

  // The groups a destroy or the stop killed, which the stop waits on.
  const killedGroups = new Set<number>();

  const lifecycle = { stopped: false };
  const testHome = process.env['ATC_TEST_HOME'];

  const holdImp = (found: FoundImp): GuestImp | null => {
    if (destroyedIDs.has(found.id)) {
      return null;
    }

    const held = imps.get(found.id);

    if (held !== undefined) {
      return held;
    }

    // impd reads a bare name as an imp in no project.
    const imp: GuestImp = {
      id: found.id,
      name: found.name,
      refs: [found.id, found.project === undefined ? found.name : `${found.project}/${found.name}`],
      home: join(guestRoot, found.name, 'home'),
      stops: new Set(),
      groups: new Set(),
    };

    imps.set(found.id, imp);

    return imp;
  };

  const admit = async (
    ref: string,
    token: string | null,
    wake: boolean,
  ): Promise<GuestAdmission> => {
    if (lifecycle.stopped) {
      return { kind: 'refused', refusal: STOPPED_REFUSAL };
    }

    const client = createImpClient({
      url: options.upstreamUrl,
      ...(token === null ? {} : { token }),
    });

    try {
      await client.exec.ticket({ name: ref });

      const found = await client.imps.get({ name: ref });

      if (wake && found.state === 'sleeping') {
        await client.imps.wake({ name: ref });
      }

      if (lifecycle.stopped) {
        return { kind: 'refused', refusal: STOPPED_REFUSAL };
      }

      const imp = holdImp(found);

      return imp === null
        ? { kind: 'refused', refusal: { code: 'NOT_FOUND', message: `imp ${ref} was destroyed` } }
        : { kind: 'admitted', imp };
    } catch (error) {
      return { kind: 'refused', refusal: toGuestRefusal(error) };
    }
  };

  const context: GuestContext = {
    guestRoot,
    baseEnv: { PATH: GUEST_PATH },
    runEnv: testHome === undefined ? {} : { ATC_TEST_HOME: testHome },
    admit: (ref, token, admitOptions) => admit(ref, token, admitOptions.wake),
    isHeld: (imp) => !lifecycle.stopped && imps.get(imp.id) === imp,
    listeners,
  };

  const releaseImp = (imp: GuestImp): unknown[] => {
    imps.delete(imp.id);

    for (const group of imp.groups) {
      killedGroups.add(group);
    }

    return [
      ...[...imp.stops].flatMap((stop) => runStep(stop)),
      ...[...imp.groups].flatMap((group) =>
        runStep(() => {
          killGroup(group);
        }),
      ),
    ];
  };

  const removeImp = (ref: string): void => {
    const imp = [...imps.values()].find((held) => held.refs.includes(ref));

    if (imp === undefined) {
      return;
    }

    destroyedIDs.add(imp.id);

    releaseImp(imp);
    rmSync(join(guestRoot, imp.name), { recursive: true, force: true });
  };

  const proxyRequest = async (request: Request, url: URL): Promise<Response> => {
    const body =
      request.method === 'GET' || request.method === 'HEAD' ? null : await request.bytes();

    const target = new URL(options.upstreamUrl);

    target.pathname = url.pathname;
    target.search = url.search;

    const upstream = await fetch(target, {
      method: request.method,
      headers: request.headers,
      body,
      redirect: 'manual',
    });

    if (url.pathname === '/rpc/imps/destroy' && upstream.ok && body !== null) {
      const ref = readImpRef(body);

      if (ref !== null) {
        removeImp(ref);
      }
    }

    // fetch already took the encoding off the body, so its old length no longer holds.
    const headers = new Headers(upstream.headers);

    headers.delete('content-encoding');
    headers.delete('content-length');

    return new Response(upstream.body, { status: upstream.status, headers: [...headers] });
  };

  const answerRequest = (
    request: Request,
    bunServer: Server<GuestSocketData>,
  ): Response | Promise<Response> | undefined => {
    const url = new URL(request.url);

    // The test impd's own proxy reads a path that starts with // as another host.
    if (url.pathname.startsWith('//')) {
      return new Response('not found', { status: 404 });
    }

    const authorization = request.headers.get('authorization');

    // The fixed test token is public, so it opens nothing here.
    if (authorization === `Bearer ${TEST_TOKEN}`) {
      return new Response(UNAUTHORIZED_BODY, {
        status: 401,
        headers: { 'content-type': 'application/json' },
      });
    }

    const route = readSocketRoute(url.pathname);

    if (route !== null) {
      const data: GuestSocketData = { route, token: readBearerToken(authorization), handler: null };

      return bunServer.upgrade(request, { data })
        ? undefined
        : new Response('expected a WebSocket upgrade', { status: 400 });
    }

    if (url.pathname === '/rpc/files/write') {
      return new Response(AGENT_OUTDATED_BODY, {
        status: 409,
        headers: { 'content-type': 'application/json' },
      });
    }

    return proxyRequest(request, url);
  };

  const server = Bun.serve<GuestSocketData>({
    port: 0,
    hostname: '127.0.0.1',
    fetch: answerRequest,
    websocket: {
      maxPayloadLength: MAX_PAYLOAD_BYTES,
      open: (socket) => {
        sockets.add(socket);

        socket.data.handler = match(socket.data.route)
          .with('exec', () => createGuestExec(socket, context))
          .with('tunnel', () => createGuestTunnel(socket, context))
          .exhaustive();
      },
      message: (socket, message) => {
        const received = typeof message === 'string' ? message : new Uint8Array(message);

        socket.data.handler?.onMessage(received);
      },
      drain: (socket) => {
        socket.data.handler?.onDrain();
      },
      close: (socket) => {
        sockets.delete(socket);
        socket.data.handler?.onClose();
      },
    },
  });

  const stopGuest = async (): Promise<void> => {
    lifecycle.stopped = true;

    const held = [...imps.values()];
    const failures = held.flatMap((imp) => releaseImp(imp));

    for (const socket of sockets) {
      failures.push(
        ...runStep(() => {
          socket.close(1001, 'the guest stopped');
        }),
      );
    }

    await server.stop(true);

    const exited = await waitUntil({
      read: () => Promise.resolve([...killedGroups].filter((group) => probeGroupAlive(group))),
      isDone: (alive) => alive.length === 0,
      onChange: () => () => {},
      clock: systemClock,
      deadlineMs: systemClock.now() + GROUP_EXIT_WAIT_MS,
      wakeAtMs: () => systemClock.now() + GROUP_EXIT_POLL_MS,
    });

    if (!exited.done) {
      failures.push(new Error('a guest process group outlived its SIGKILL'));
    }

    for (const imp of held) {
      failures.push(
        ...runStep(() => {
          rmSync(join(guestRoot, imp.name), { recursive: true, force: true });
        }),
      );
    }

    if (failures.length > 0) {
      throw new AggregateError(failures, 'the stand-in guest stopped with failures');
    }
  };

  const stop = options.registerCleanup === false ? stopGuest : registerTestCleanup(stopGuest);

  return { url: `http://127.0.0.1:${String(server.port)}`, stop };
}

function toGuestRefusal(error: unknown): GuestRefusal {
  if (!(error instanceof Error)) {
    return { code: null, message: String(error) };
  }

  const code = 'code' in error && typeof error.code === 'string' ? error.code : null;
  const data: unknown = 'data' in error ? error.data : undefined;

  return { code, message: error.message, ...(data === undefined ? {} : { data }) };
}

function runStep(step: () => void): unknown[] {
  try {
    step();

    return [];
  } catch (error) {
    return [error];
  }
}

// A group that already exited is gone, which is what the kill asked for.
function killGroup(group: number): void {
  if (probeGroupAlive(group)) {
    process.kill(-group, 'SIGKILL');
  }
}

// A destroy names the imp by its ID, its name or project/name. An id field beside the name is
// impd's check that the name still means that imp, so it names the imp exactly.
function readImpRef(body: Uint8Array): string | null {
  try {
    const parsed: unknown = JSON.parse(new TextDecoder().decode(body));
    const input = isRecord(parsed) ? parsed['json'] : null;
    const ref = isRecord(input) ? (input['id'] ?? input['name']) : null;

    return typeof ref === 'string' ? ref : null;
  } catch {
    return null;
  }
}

function readSocketRoute(pathname: string): GuestSocketData['route'] | null {
  return match(pathname)
    .returnType<GuestSocketData['route'] | null>()
    .with('/exec', () => 'exec')
    .with('/tunnel', () => 'tunnel')
    .otherwise(() => null);
}

function readBearerToken(authorization: string | null): string | null {
  const prefix = 'Bearer ';

  return authorization?.startsWith(prefix) === true ? authorization.slice(prefix.length) : null;
}
