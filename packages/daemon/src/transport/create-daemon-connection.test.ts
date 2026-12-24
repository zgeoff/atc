import { expect, mock, onTestFinished, test } from 'bun:test';
import { join } from 'node:path';
import { buildStubClock } from '@atc/core/test-utils/build-stub-clock';
import { buildMockRestartResult } from '@atc/protocol/test-utils/build-mock-restart-result';
import { buildMockSessionDescriptor } from '@atc/protocol/test-utils/build-mock-session-descriptor';
import { buildPeerRequestLine } from '@atc/protocol/test-utils/build-peer-request-line';
import { buildStubPeerSocket } from '@atc/protocol/test-utils/build-stub-peer-socket';
import { openRawDaemonClient as openDaemonClient } from '@atc/protocol/test-utils/open-raw-daemon-client';
import { parsePeerFrame } from '@atc/protocol/test-utils/parse-peer-frame';
import type { PeerFrame } from '@atc/protocol/test-utils/parse-peer-frame';
import { MAX_LINE, PROTOCOL_V } from '@atc/protocol/wire';
import { buildMockFleetEntry } from '@atc/store/test-utils/build-mock-fleet-entry';
import { buildMockMessageRecord } from '@atc/store/test-utils/build-mock-message-record';
import { openTestStateStore } from '@atc/store/test-utils/open-test-state-store';
import type { DaemonEvent, SessionID } from '@atcx/contract';
import { toDaemonID, toMessageID, toSessionID } from '@atcx/contract';
import { AtcError, CONTRACT_MAJOR } from '@atcx/contract/light';
import { registerTestCleanup, waitFor } from '@zgeoff/testing';
import { createTempDir } from '@zgeoff/testing/fs';
import { run } from '@zgeoff/testing/process';
import { buildTargetAccessFromGrants } from '../auth/build-target-access-from-grants';
import { createRuntimeAuthBinder } from '../auth/create-runtime-auth-binder';
import { isTreeInReach } from '../auth/is-tree-in-reach';
import { createSessionManager } from '../sessions/create-session-manager';
import { buildMockAgentEntry } from '../test-utils/build-mock-agent-entry';
import { buildMockAgentList } from '../test-utils/build-mock-agent-list';
import { buildMockAuthBinding } from '../test-utils/build-mock-auth-binding';
import { buildMockExecutionTarget } from '../test-utils/build-mock-execution-target';
import { buildMockTargetEntry } from '../test-utils/build-mock-target-entry';
import { buildStubBinderBroker } from '../test-utils/build-stub-binder-broker';
import { buildStubDaemonContext } from '../test-utils/build-stub-daemon-context';
import { buildStubHarnessAdapter } from '../test-utils/build-stub-harness-adapter';
import { buildStubLog } from '../test-utils/build-stub-log';
import { buildStubMemoryProvider } from '../test-utils/build-stub-memory-provider';
import { startConnectionListener } from '../test-utils/start-connection-listener';
import type { DaemonContext } from '../types';
import { createDaemonConnection } from './create-daemon-connection';
import { createEventSignal } from './create-event-signal';
import { createEventTrail } from './create-event-trail';

function setupTest() {
  const temporaryDirectory = createTempDir('atc-daemon-connection-');

  const openStore = async () => {
    const dbPath = join(temporaryDirectory.path, 'state.db');

    const store = await openTestStateStore(dbPath);

    registerTestCleanup(() => store.stop());

    return store;
  };

  return {
    socketPath: join(temporaryDirectory.path, 'daemon.sock'),
    createGrantedSession: async () => {
      const store = await openStore();

      const host = buildStubBinderBroker('atc-');
      const binder = createRuntimeAuthBinder(store, []);
      const hostKey = toSessionID('s-grant');

      host.setIdentity({
        name: 'atc-runtime',
        scope: 'manage',
        hosts: ['atc-*'],
        grantable: ['glm', 'judge'],
      });

      host.createSecret('glm', 'custom', [
        { host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
      ]);

      host.createSecret('judge', 'custom', [
        { host: 'judge.example', header: 'authorization', scheme: 'bearer' },
      ]);

      const attemptID = await binder.createBinding(host, {
        hostKey,
        target: 'box',
        targetIdentity: 'remote-vm:test',
        binding: buildMockAuthBinding({
          profiles: ['glm'],
          secrets: [
            {
              secret: 'glm',
              kind: 'custom',
              rules: [{ host: 'api.z.ai', header: 'authorization', scheme: 'bearer' }],
            },
          ],
          hash: 'h1',
        }),
      });

      await binder.updateReady(hostKey, attemptID);

      host.calls.length = 0;

      return {
        hostKey,
        host,
        readGrants: () => store.readAuthGrants(hostKey),
        contextOverrides: {
          revokeSessionAuth: async (id: SessionID) => {
            await binder.revokeBinding(host, id);

            return true;
          },
          updateSessionAuth: async (id: SessionID) => {
            const revision = await binder.updateBinding(
              host,
              id,
              buildMockAuthBinding({
                profiles: ['judge'],
                secrets: [
                  {
                    secret: 'judge',
                    kind: 'custom',
                    rules: [{ host: 'judge.example', header: 'authorization', scheme: 'bearer' }],
                  },
                ],
                hash: 'h2',
              }),
            );

            return { revision, restartPending: [] };
          },
        },
      };
    },
    createTrail: async () => {
      const store = await openStore();

      const manager = createSessionManager({
        legacyBrokerPlaceholders: [],
        fallback: null,
        store,
        statusPath: join(temporaryDirectory.path, 'status.json'),
        adapters: [buildStubHarnessAdapter()],
        targets: [
          buildMockExecutionTarget({
            id: 'local',
            identity: 'local-pty:test',
            provider: buildStubMemoryProvider({ kind: 'local-pty' }),
          }),
        ],
      });

      registerTestCleanup(() => {
        manager.detachAll();
      });

      const clock = buildStubClock(1_000_000);

      return createEventTrail({ manager, store, clock, eventSignal: createEventSignal(clock) });
    },
  };
}

test('it answers a peer client request with what its procedure returns', async () => {
  const ctx = setupTest();

  startConnectionListener(ctx.socketPath, buildStubDaemonContext({ ackSession: () => true }));

  const client = await openDaemonClient(ctx.socketPath);

  onTestFinished(() => {
    client.stop();
  });

  await client.sendHello('atc/test');

  const answer = await client.sendRequest('session.ack', { session: 's-1' });

  expect(answer).toStrictEqual({});
});

test("it refuses a request through a session's bridge whose method its atc access cannot open", async () => {
  const ctx = setupTest();

  startConnectionListener(
    ctx.socketPath,
    buildStubDaemonContext({
      findHeldAtcAccess: () => ({
        scopes: ['read', 'message', 'spawn', 'kill'],
        grant: { target: 'box', targetIdentity: 'remote:a' },
        parent: null,
        spawner: null,
      }),
    }),
    null,
    { id: toSessionID('s-1'), isBridgeCurrent: () => true },
  );

  const client = await openDaemonClient(ctx.socketPath);

  onTestFinished(() => {
    client.stop();
  });

  await client.sendHello('atc/test');

  await expect(client.sendRequest('dirs.list', {})).rejects.toMatchObject({
    code: 'unauthorized',
    message: "dirs.list is closed to a session's atc access",
  });
});

test("it refuses a request through a session's bridge that needs a scope the session does not hold", async () => {
  const ctx = setupTest();

  startConnectionListener(
    ctx.socketPath,
    buildStubDaemonContext({
      ackSession: () => true,
      findHeldAtcAccess: () => ({
        scopes: ['read'],
        grant: { target: 'box', targetIdentity: 'remote:a' },
        parent: null,
        spawner: null,
      }),
    }),
    null,
    { id: toSessionID('s-1'), isBridgeCurrent: () => true },
  );

  const client = await openDaemonClient(ctx.socketPath);

  onTestFinished(() => {
    client.stop();
  });

  await client.sendHello('atc/test');

  await expect(client.sendRequest('session.ack', { session: 's-1' })).rejects.toMatchObject({
    code: 'unauthorized',
    message:
      "session.ack needs atc scope message, which session 's-1' does not hold; ask the owner to start a new session with message in its atcAccess",
  });
});

test("it ejects a session it can see through a session's bridge that holds spawn, and answers the handoff turn", async () => {
  const ctx = setupTest();

  startConnectionListener(
    ctx.socketPath,
    buildStubDaemonContext({
      canSeeSession: () => true,
      collectSubtree: () => new Set([toSessionID('s-2')]),
      ejectSession: () => Promise.resolve({ turn: 3 }),
      findHeldAtcAccess: () => ({
        scopes: ['spawn'],
        grant: { target: 'box', targetIdentity: 'remote:a' },
        parent: null,
        spawner: null,
      }),
    }),
    null,
    { id: toSessionID('s-1'), isBridgeCurrent: () => true },
  );

  const client = await openDaemonClient(ctx.socketPath);

  onTestFinished(() => {
    client.stop();
  });

  await client.sendHello('atc/test');

  await expect(
    client.sendRequest('session.eject', { session: 's-2', prompt: 'carry on' }),
  ).resolves.toStrictEqual({ turn: 3 });
});

test("it refuses an eject through a session's bridge that does not hold spawn, and ejects nothing", async () => {
  const ctx = setupTest();
  const ejectSession = mock<DaemonContext['ejectSession']>(() => Promise.resolve({ turn: 3 }));

  startConnectionListener(
    ctx.socketPath,
    buildStubDaemonContext({
      canSeeSession: () => true,
      ejectSession,
      findHeldAtcAccess: () => ({
        scopes: ['read', 'message'],
        grant: { target: 'box', targetIdentity: 'remote:a' },
        parent: null,
        spawner: null,
      }),
    }),
    null,
    { id: toSessionID('s-1'), isBridgeCurrent: () => true },
  );

  const client = await openDaemonClient(ctx.socketPath);

  onTestFinished(() => {
    client.stop();
  });

  await client.sendHello('atc/test');

  const ejected = client.sendRequest('session.eject', { session: 's-2', prompt: 'carry on' });

  await expect(ejected).rejects.toMatchObject({
    code: 'unauthorized',
    message:
      "session.eject needs atc scope spawn, which session 's-1' does not hold; ask the owner to start a new session with spawn in its atcAccess",
  });

  expect(ejectSession).not.toHaveBeenCalled();
});

test("it refuses a full read through a session's bridge that holds read without transcript, for a session it can see", async () => {
  const ctx = setupTest();

  startConnectionListener(
    ctx.socketPath,
    buildStubDaemonContext({
      canSeeSession: () => true,
      collectSubtree: () => new Set([toSessionID('s-2')]),
      loadFullTranscript: () => Promise.resolve({ rows: [], cursor: 'c-1', more: false }),
      findHeldAtcAccess: () => ({
        scopes: ['read'],
        grant: { target: 'box', targetIdentity: 'remote:a' },
        parent: null,
        spawner: null,
      }),
    }),
    null,
    { id: toSessionID('s-1'), isBridgeCurrent: () => true },
  );

  const client = await openDaemonClient(ctx.socketPath);

  onTestFinished(() => {
    client.stop();
  });

  await client.sendHello('atc/test');

  await expect(
    client.sendRequest('session.readFull', { session: 's-2', limit: 50 }),
  ).rejects.toMatchObject({ code: 'unauthorized' });
});

test("it answers a summary read through a session's bridge that holds read, for a session it can see", async () => {
  const ctx = setupTest();

  startConnectionListener(
    ctx.socketPath,
    buildStubDaemonContext({
      canSeeSession: () => true,
      isSessionVisible: () => true,
      collectSubtree: () => new Set([toSessionID('s-2')]),
      loadSessionTranscript: () =>
        Promise.resolve({ path: 'p', page: { rows: [], offset: 0, more: false } }),
      findHeldAtcAccess: () => ({
        scopes: ['read'],
        grant: { target: 'box', targetIdentity: 'remote:a' },
        parent: null,
        spawner: null,
      }),
    }),
    null,
    { id: toSessionID('s-1'), isBridgeCurrent: () => true },
  );

  const client = await openDaemonClient(ctx.socketPath);

  onTestFinished(() => {
    client.stop();
  });

  await client.sendHello('atc/test');

  const answer = await client.sendRequest('session.read', { session: 's-2', limit: 50 });

  expect(answer).toMatchObject({ rows: [], more: false });
});

test("it answers a request through a session's bridge that a scope the session holds opens", async () => {
  const ctx = setupTest();

  startConnectionListener(
    ctx.socketPath,
    buildStubDaemonContext({
      ackSession: () => true,
      findHeldAtcAccess: () => ({
        scopes: ['message'],
        grant: { target: 'box', targetIdentity: 'remote:a' },
        parent: null,
        spawner: null,
      }),
    }),
    null,
    { id: toSessionID('s-1'), isBridgeCurrent: () => true },
  );

  const client = await openDaemonClient(ctx.socketPath);

  onTestFinished(() => {
    client.stop();
  });

  await client.sendHello('atc/test');

  const answer = await client.sendRequest('session.ack', { session: 's-1' });

  expect(answer).toStrictEqual({});
});

test("it refuses a request through a session's bridge once the session has started again", async () => {
  const ctx = setupTest();
  let current = true;

  startConnectionListener(
    ctx.socketPath,
    buildStubDaemonContext({
      findHeldAtcAccess: () => ({
        scopes: ['read'],
        grant: { target: 'box', targetIdentity: 'remote:a' },
        parent: null,
        spawner: null,
      }),
    }),
    null,
    { id: toSessionID('s-1'), isBridgeCurrent: () => current },
  );

  const client = await openDaemonClient(ctx.socketPath);

  onTestFinished(() => {
    client.stop();
  });

  await client.sendHello('atc/test');

  current = false;

  await expect(client.sendRequest('session.list', {})).rejects.toMatchObject({
    code: 'unauthorized',
    message: "session 's-1' started or moved again since this connection opened",
  });
});

test('it refuses a request through the bridge of a session that holds no atc access', async () => {
  const ctx = setupTest();

  startConnectionListener(ctx.socketPath, buildStubDaemonContext(), null, {
    id: toSessionID('s-1'),
    isBridgeCurrent: () => true,
  });

  const client = await openDaemonClient(ctx.socketPath);

  onTestFinished(() => {
    client.stop();
  });

  await client.sendHello('atc/test');

  await expect(client.sendRequest('session.list', {})).rejects.toMatchObject({
    code: 'unauthorized',
    message: "session 's-1' holds no atc access",
  });
});

test("it refuses a handshake through a session's bridge that acts as a principal", async () => {
  const ctx = setupTest();

  startConnectionListener(ctx.socketPath, buildStubDaemonContext(), null, {
    id: toSessionID('s-1'),
    isBridgeCurrent: () => true,
  });

  const client = await openDaemonClient(ctx.socketPath);

  onTestFinished(() => {
    client.stop();
  });

  await expect(client.sendHello('atc/test', { principal: 'chat' })).rejects.toMatchObject({
    code: 'unauthorized',
    message: "a session's atc access acts as no principal",
  });
});

test('it refuses a peer client request with the code its procedure throws', async () => {
  const ctx = setupTest();

  startConnectionListener(ctx.socketPath, buildStubDaemonContext({ ackSession: () => false }));

  const client = await openDaemonClient(ctx.socketPath);

  onTestFinished(() => {
    client.stop();
  });

  await client.sendHello('atc/test');

  await expect(client.sendRequest('session.ack', { session: 's-2' })).rejects.toMatchObject({
    code: 'no_such_session',
    message: "no session 's-2'",
  });
});

test.each([
  ['bad_args', "plugin folder '/plugins/band' does not exist"],
  ['unsupported_operation', 'the agent refuses this start'],
] as const)(
  'it refuses a peer adopt with the %s code the session throws',
  async (code, message) => {
    const ctx = setupTest();

    startConnectionListener(
      ctx.socketPath,
      buildStubDaemonContext({ adoptSession: () => Promise.reject(new AtcError(code, message)) }),
    );

    const client = await openDaemonClient(ctx.socketPath);

    onTestFinished(() => {
      client.stop();
    });

    await client.sendHello('atc/test');

    await expect(
      client.sendRequest('session.adopt', { session: 's-13', cols: 90, rows: 28 }),
    ).rejects.toMatchObject({ code, message });
  },
);

test('it refuses peer params the schema refuses with the first issue as bad_args', async () => {
  const ctx = setupTest();

  startConnectionListener(ctx.socketPath, buildStubDaemonContext());

  const client = await openDaemonClient(ctx.socketPath);

  onTestFinished(() => {
    client.stop();
  });

  await client.sendHello('atc/test');

  await expect(client.sendRequest('daemon.backup', { path: 'relative.db' })).rejects.toMatchObject({
    code: 'bad_args',
    message: 'daemon.backup path must be an absolute path',
  });
});

test('it rejects a message without text as bad_args', async () => {
  const ctx = setupTest();

  startConnectionListener(ctx.socketPath, buildStubDaemonContext());

  const client = await openDaemonClient(ctx.socketPath);

  onTestFinished(() => {
    client.stop();
  });

  await client.sendHello('atc/test');

  await expect(client.sendRequest('session.message', { session: 's-1' })).rejects.toMatchObject({
    code: 'bad_args',
    message: 'session.message requires text',
  });
});

test('it rejects message.get without a message as bad_args', async () => {
  const ctx = setupTest();

  startConnectionListener(ctx.socketPath, buildStubDaemonContext());

  const client = await openDaemonClient(ctx.socketPath);

  onTestFinished(() => {
    client.stop();
  });

  await client.sendHello('atc/test');

  await expect(client.sendRequest('message.get', {})).rejects.toMatchObject({
    code: 'bad_args',
    message: 'message.get requires a message',
  });
});

test('it refuses a peer method no procedure answers', async () => {
  const ctx = setupTest();

  startConnectionListener(ctx.socketPath, buildStubDaemonContext());

  const client = await openDaemonClient(ctx.socketPath);

  onTestFinished(() => {
    client.stop();
  });

  await client.sendHello('atc/test');

  await expect(client.sendRequest('session.nope')).rejects.toMatchObject({
    code: 'unknown_method',
    message: "unknown method 'session.nope'",
  });
});

test('it keeps a peer connection open and answering after it refuses an unknown method', async () => {
  const peer = buildStubPeerSocket();
  const conn = createDaemonConnection(peer.socket, buildStubDaemonContext());

  conn.applyChunk(
    buildPeerRequestLine('1', '/daemon/hello', {
      client: 'atc/test',
      protocol: PROTOCOL_V,
      major: CONTRACT_MAJOR,
    }),
  );

  await peer.waitForAnswer('1');

  conn.applyChunk(buildPeerRequestLine('2', '/session/levitate', {}));

  const refused = await peer.waitForAnswer('2');

  conn.applyChunk(buildPeerRequestLine('3', '/daemon/ping', {}));

  const pong = await peer.waitForAnswer('3');

  expect(refused).toMatchObject({ body: { code: 'unknown_method' } });
  expect(pong).toMatchObject({ body: {} });
  expect(peer.hasEnded()).toBeFalse();
});

test.each(['GET', 'HEAD', 'OPTIONS'])(
  'it refuses a %s peer request for a procedure it serves as an unknown method, and keeps the connection',
  async (method) => {
    const peer = buildStubPeerSocket();
    const conn = createDaemonConnection(peer.socket, buildStubDaemonContext());

    conn.applyChunk(
      buildPeerRequestLine('1', '/daemon/hello', {
        client: 'atc/test',
        protocol: PROTOCOL_V,
        major: CONTRACT_MAJOR,
      }),
    );

    await peer.waitForAnswer('1');

    conn.applyChunk(
      `${JSON.stringify({
        id: '2',
        kind: 'request',
        json: { url: '/daemon/ping?data=%7B%22json%22%3A%7B%7D%7D', method },
      })}\n`,
    );

    const refused = await peer.waitForAnswer('2');

    expect(refused).toMatchObject({
      status: 500,
      body: { code: 'unknown_method', message: "unknown method 'daemon.ping'" },
    });

    expect(peer.hasEnded()).toBeFalse();
  },
);

test('it refuses a peer request before the handshake and ends the connection', async () => {
  const ctx = setupTest();

  startConnectionListener(ctx.socketPath, buildStubDaemonContext());

  const client = await openDaemonClient(ctx.socketPath);

  onTestFinished(() => {
    client.stop();
  });

  const refused = client.sendRequest('daemon.ping');

  await expect(refused).rejects.toMatchObject({
    code: 'unauthorized',
    message: 'daemon.hello must be the first request',
  });

  await waitFor(() => {
    expect(client.isClosed()).toBeTrue();
  });
});

test('it refuses a peer handshake with no contract major and ends the connection', async () => {
  const ctx = setupTest();

  startConnectionListener(ctx.socketPath, buildStubDaemonContext());

  const client = await openDaemonClient(ctx.socketPath);

  onTestFinished(() => {
    client.stop();
  });

  const refused = client.sendRequest('daemon.hello', {
    client: 'atc/old',
    protocol: 14,
    major: undefined,
  });

  await expect(refused).rejects.toMatchObject({
    code: 'protocol_mismatch',
    message: expect.stringContaining("update the client to the daemon's release"),
    data: { daemonProtocol: PROTOCOL_V, daemonMajor: CONTRACT_MAJOR },
  });

  await waitFor(() => {
    expect(client.isClosed()).toBeTrue();
  });
});

test('it tells a peer client on a later contract major to update the daemon', async () => {
  const ctx = setupTest();

  startConnectionListener(ctx.socketPath, buildStubDaemonContext());

  const client = await openDaemonClient(ctx.socketPath);

  onTestFinished(() => {
    client.stop();
  });

  await expect(
    client.sendRequest('daemon.hello', { client: 'atc/new', major: CONTRACT_MAJOR + 1 }),
  ).rejects.toMatchObject({
    code: 'protocol_mismatch',
    message: expect.stringContaining(
      'update the daemon to an atc release that speaks contract major',
    ),
    data: { daemonProtocol: PROTOCOL_V, daemonMajor: CONTRACT_MAJOR },
  });
});

test('it refuses a peer handshake of another contract major with protocol_mismatch though it holds a field the schema lacks', async () => {
  const ctx = setupTest();

  startConnectionListener(ctx.socketPath, buildStubDaemonContext());

  const client = await openDaemonClient(ctx.socketPath);

  onTestFinished(() => {
    client.stop();
  });

  await expect(
    client.sendRequest('daemon.hello', {
      client: 'atc/new',
      major: CONTRACT_MAJOR + 1,
      lens: 'wide',
    }),
  ).rejects.toMatchObject({ code: 'protocol_mismatch' });
});

test('it accepts a peer handshake from a client build of another minor version', async () => {
  const ctx = setupTest();

  startConnectionListener(ctx.socketPath, buildStubDaemonContext());

  const client = await openDaemonClient(ctx.socketPath);

  onTestFinished(() => {
    client.stop();
  });

  await expect(
    client.sendRequest('daemon.hello', {
      client: `atc/${CONTRACT_MAJOR}.0.1`,
      protocol: PROTOCOL_V,
      major: CONTRACT_MAJOR,
    }),
  ).resolves.toMatchObject({ daemon: 'atc/test' });
});

test('it refuses a peer handshake that holds a field the schema lacks with bad_args', async () => {
  const ctx = setupTest();

  startConnectionListener(ctx.socketPath, buildStubDaemonContext());

  const client = await openDaemonClient(ctx.socketPath);

  onTestFinished(() => {
    client.stop();
  });

  await expect(
    client.sendRequest('daemon.hello', { client: 'atc/test', lens: 'wide' }),
  ).rejects.toMatchObject({ code: 'bad_args' });
});

test('it refuses an owner-only procedure to a peer client that acts as a principal', async () => {
  const ctx = setupTest();

  startConnectionListener(ctx.socketPath, buildStubDaemonContext());

  const client = await openDaemonClient(ctx.socketPath);

  onTestFinished(() => {
    client.stop();
  });

  await client.sendHello('atc/test', { principal: 'narrow' });

  await expect(client.sendRequest('daemon.quit')).rejects.toMatchObject({
    code: 'unauthorized',
    message: "daemon.quit is open to the daemon's owner only",
  });
});

test('it delivers the connection events to a peer client through its subscription', async () => {
  const ctx = setupTest();
  const connections = startConnectionListener(ctx.socketPath, buildStubDaemonContext());

  const client = await openDaemonClient(ctx.socketPath);

  onTestFinished(() => {
    client.stop();
  });

  const events: DaemonEvent[] = [];

  client.onEvent = (event) => {
    events.push(event);
  };

  await client.sendHello('atc/test');

  connections[0]?.sendEvent({ version: PROTOCOL_V, ev: 'SessionRemoved', sessionID: 's-gone' });

  await waitFor(() => {
    expect(events).toStrictEqual([{ ev: 'SessionRemoved', sessionID: 's-gone' }]);
  });
});

test('it delivers a peer client that acts as a principal no event of a session out of its reach', async () => {
  const ctx = setupTest();

  const connections = startConnectionListener(
    ctx.socketPath,
    buildStubDaemonContext({
      buildTargetAccess: () => buildTargetAccessFromGrants([]),
      canSeeSession: (sessionID) => sessionID === 's-seen',
    }),
  );

  const client = await openDaemonClient(ctx.socketPath);

  onTestFinished(() => {
    client.stop();
  });

  const events: DaemonEvent[] = [];

  client.onEvent = (event) => {
    events.push(event);
  };

  await client.sendHello('atc/test', { principal: 'narrow' });

  connections[0]?.sendOutput(
    toSessionID('s-hidden'),
    { version: PROTOCOL_V, ev: 'SessionOutput', sessionID: 's-hidden', seq: 1, data: 'secret' },
    6,
  );

  connections[0]?.sendOutput(
    toSessionID('s-seen'),
    { version: PROTOCOL_V, ev: 'SessionOutput', sessionID: 's-seen', seq: 1, data: 'shown' },
    5,
  );

  await waitFor(() => {
    expect(events).toStrictEqual([
      { ev: 'SessionOutput', sessionID: 's-seen', seq: 1, data: 'shown' },
    ]);
  });
});

test("it delivers a session's bridge with read the events of the session and its subtree alone", async () => {
  const ctx = setupTest();

  const tree = [
    { id: toSessionID('parent'), parent: null, target: 'box', targetIdentity: 'remote:a' },
    {
      id: toSessionID('holder'),
      parent: toSessionID('parent'),
      target: 'box',
      targetIdentity: 'remote:a',
    },
    {
      id: toSessionID('child'),
      parent: toSessionID('parent'),
      target: 'box',
      targetIdentity: 'remote:a',
    },
    { id: toSessionID('stranger'), parent: null, target: 'box', targetIdentity: 'remote:a' },
  ];

  const connections = startConnectionListener(
    ctx.socketPath,
    buildStubDaemonContext({
      findHeldAtcAccess: () => ({
        scopes: ['read'],
        grant: { target: 'box', targetIdentity: 'remote:a' },
        parent: toSessionID('parent'),
        spawner: null,
      }),
      collectSubtree: () => new Set([toSessionID('child')]),
      findSessionGrant: () => ({ target: 'box', targetIdentity: 'remote:a' }),
      canSeeSession: (id, access) => isTreeInReach(tree, id, access),
    }),
    null,
    { id: toSessionID('holder'), isBridgeCurrent: () => true },
  );

  const client = await openDaemonClient(ctx.socketPath);

  onTestFinished(() => {
    client.stop();
  });

  const events: DaemonEvent[] = [];

  client.onEvent = (event) => {
    events.push(event);
  };

  await client.sendHello('atc/test');

  for (const id of ['parent', 'stranger', 'holder', 'child']) {
    connections[0]?.sendEvent({ version: PROTOCOL_V, ev: 'SessionRemoved', sessionID: id });
  }

  await waitFor(() => {
    expect(events).toStrictEqual([
      { ev: 'SessionRemoved', sessionID: 'holder' },
      { ev: 'SessionRemoved', sessionID: 'child' },
    ]);
  });
});

test("it delivers a session's bridge with spawn alone no event of the session, its subtree, its parent or a stranger", async () => {
  const ctx = setupTest();

  const tree = [
    { id: toSessionID('parent'), parent: null, target: 'box', targetIdentity: 'remote:a' },
    {
      id: toSessionID('holder'),
      parent: toSessionID('parent'),
      target: 'box',
      targetIdentity: 'remote:a',
    },
    {
      id: toSessionID('child'),
      parent: toSessionID('parent'),
      target: 'box',
      targetIdentity: 'remote:a',
    },
    { id: toSessionID('stranger'), parent: null, target: 'box', targetIdentity: 'remote:a' },
  ];

  const connections = startConnectionListener(
    ctx.socketPath,
    buildStubDaemonContext({
      findHeldAtcAccess: () => ({
        scopes: ['spawn'],
        grant: { target: 'box', targetIdentity: 'remote:a' },
        parent: toSessionID('parent'),
        spawner: null,
      }),
      collectSubtree: () => new Set([toSessionID('child')]),
      findSessionGrant: () => ({ target: 'box', targetIdentity: 'remote:a' }),

      canSeeSession: (id, access) =>
        id === toSessionID('marker') || isTreeInReach(tree, id, access),
    }),
    null,
    { id: toSessionID('holder'), isBridgeCurrent: () => true },
  );

  const client = await openDaemonClient(ctx.socketPath);

  onTestFinished(() => {
    client.stop();
  });

  const events: DaemonEvent[] = [];

  client.onEvent = (event) => {
    events.push(event);
  };

  await client.sendHello('atc/test');

  for (const id of ['holder', 'child', 'parent', 'stranger', 'marker']) {
    connections[0]?.sendEvent({ version: PROTOCOL_V, ev: 'SessionRemoved', sessionID: id });
  }

  await waitFor(() => {
    expect(events).toStrictEqual([{ ev: 'SessionRemoved', sessionID: 'marker' }]);
  });
});

test.each([
  {
    label: 'the handshake',
    method: 'daemon.quit',
    params: {},
    hello: { principal: 'narrow' },
    as: undefined,
  },
  {
    label: 'the handshake',
    method: 'daemon.backup',
    params: { path: '/backup.db' },
    hello: { principal: 'narrow' },
    as: undefined,
  },
  { label: 'a request header', method: 'daemon.quit', params: {}, hello: {}, as: 'narrow' },
  {
    label: 'a request header',
    method: 'daemon.backup',
    params: { path: '/backup.db' },
    hello: {},
    as: 'narrow',
  },
  {
    label: 'the handshake',
    method: 'workspaces.prune',
    params: {},
    hello: { principal: 'narrow' },
    as: undefined,
  },
  {
    label: 'the handshake',
    method: 'daemon.restarted',
    params: {},
    hello: { principal: 'narrow' },
    as: undefined,
  },
  {
    label: 'the handshake',
    method: 'fleet.restore',
    params: {},
    hello: { principal: 'narrow' },
    as: undefined,
  },
  {
    label: 'the handshake',
    method: 'session.auth.revoke',
    params: { session: 's-grant' },
    hello: { principal: 'narrow' },
    as: undefined,
  },
  {
    label: 'the handshake',
    method: 'session.auth.rebind',
    params: { session: 's-grant' },
    hello: { principal: 'narrow' },
    as: undefined,
  },
  { label: 'a request header', method: 'workspaces.prune', params: {}, hello: {}, as: 'narrow' },
  { label: 'a request header', method: 'daemon.restarted', params: {}, hello: {}, as: 'narrow' },
  { label: 'a request header', method: 'fleet.restore', params: {}, hello: {}, as: 'narrow' },
  {
    label: 'a request header',
    method: 'session.auth.revoke',
    params: { session: 's-grant' },
    hello: {},
    as: 'narrow',
  },
  {
    label: 'a request header',
    method: 'session.auth.rebind',
    params: { session: 's-grant' },
    hello: {},
    as: 'narrow',
  },
])('it refuses a principal given in $label the owner-only $method', async (row) => {
  const ctx = setupTest();

  startConnectionListener(ctx.socketPath, buildStubDaemonContext());

  const client = await openDaemonClient(ctx.socketPath);

  onTestFinished(() => {
    client.stop();
  });

  await client.sendHello('atc/test', row.hello);

  await expect(client.sendRequest(row.method, row.params, row.as)).rejects.toMatchObject({
    code: 'unauthorized',
    message: `${row.method} is open to the daemon's owner only`,
  });
});

test.each(['session.auth.revoke', 'session.auth.rebind'])(
  'it refuses %s to a principal, leaves the session grant held and never reaches the broker',
  async (method) => {
    const ctx = setupTest();

    const session = await ctx.createGrantedSession();
    const grantsBefore = await session.readGrants();

    startConnectionListener(ctx.socketPath, buildStubDaemonContext(session.contextOverrides));

    const client = await openDaemonClient(ctx.socketPath);

    onTestFinished(() => {
      client.stop();
    });

    await client.sendHello('atc/test', { principal: 'narrow' });

    const refused = client.sendRequest(method, { session: session.hostKey });

    await Promise.allSettled([refused]);

    const grantsAfter = await session.readGrants();

    await expect(refused).rejects.toMatchObject({ code: 'unauthorized' });

    expect(grantsAfter).toStrictEqual(grantsBefore);
    expect(session.host.calls).toStrictEqual([]);
  },
);

test("it runs an owner-only procedure for the daemon's owner", async () => {
  const ctx = setupTest();
  const quit = mock(() => {});

  startConnectionListener(ctx.socketPath, buildStubDaemonContext({ quitDaemon: quit }));

  const client = await openDaemonClient(ctx.socketPath);

  onTestFinished(() => {
    client.stop();
  });

  await client.sendHello('atc/test');

  const answer = await client.sendRequest('daemon.quit');

  expect(answer).toStrictEqual({});
  expect(quit).toHaveBeenCalledOnce();
});

test.each([
  {
    method: 'fleet.restore',
    params: {},
    overrides: { restoreFleet: () => Promise.resolve(0) },
    answer: { restored: 0 },
  },
  {
    method: 'daemon.backup',
    params: { path: '/owner-backup.db' },
    overrides: { writeStateBackup: () => Promise.resolve(4096) },
    answer: { path: '/owner-backup.db', bytes: 4096 },
  },
  {
    method: 'daemon.restarted',
    params: { result: buildMockRestartResult() },
    overrides: { announceRestart: () => Promise.resolve() },
    answer: {},
  },
])('it runs the owner-only $method for the daemon owner', async (row) => {
  const ctx = setupTest();

  startConnectionListener(ctx.socketPath, buildStubDaemonContext(row.overrides));

  const client = await openDaemonClient(ctx.socketPath);

  onTestFinished(() => {
    client.stop();
  });

  await client.sendHello('atc/test');

  await expect(client.sendRequest(row.method, row.params)).resolves.toStrictEqual(row.answer);
});

test.each(['session.auth.revoke', 'session.auth.rebind'])(
  'it runs the owner-only %s for the daemon owner, which answers a missing session with no_such_session',
  async (method) => {
    const ctx = setupTest();

    startConnectionListener(
      ctx.socketPath,
      buildStubDaemonContext({
        revokeSessionAuth: () => Promise.resolve(false),
        updateSessionAuth: () => Promise.resolve(null),
      }),
    );

    const client = await openDaemonClient(ctx.socketPath);

    onTestFinished(() => {
      client.stop();
    });

    await client.sendHello('atc/test');

    await expect(client.sendRequest(method, {})).rejects.toMatchObject({ code: 'no_such_session' });
  },
);

test('it keeps answering the owner connection after it refuses an owner-only method to a principal connection', async () => {
  const ctx = setupTest();

  startConnectionListener(ctx.socketPath, buildStubDaemonContext());

  const owner = await openDaemonClient(ctx.socketPath);
  const principal = await openDaemonClient(ctx.socketPath);

  onTestFinished(() => {
    owner.stop();
    principal.stop();
  });

  await owner.sendHello('atc/test');
  await principal.sendHello('atc/test', { principal: 'narrow' });

  const refused = principal.sendRequest('fleet.restore', {});

  await Promise.allSettled([refused]);

  const pinged = await owner.sendRequest('daemon.ping', {});

  await expect(refused).rejects.toMatchObject({
    code: 'unauthorized',
    message: "fleet.restore is open to the daemon's owner only",
  });

  expect(pinged).toStrictEqual({});
});

test("it reads events for a principal connection under the principal's access, and for the owner under none", async () => {
  const ctx = setupTest();

  const readEvents = mock<DaemonContext['readEvents']>(() =>
    Promise.resolve({ events: [], more: false }),
  );

  startConnectionListener(
    ctx.socketPath,
    buildStubDaemonContext({
      readEvents,
      buildTargetAccess: () =>
        buildTargetAccessFromGrants([{ target: 'box', targetIdentity: 'remote:a' }]),
    }),
  );

  const owner = await openDaemonClient(ctx.socketPath);
  const principal = await openDaemonClient(ctx.socketPath);

  onTestFinished(() => {
    owner.stop();
    principal.stop();
  });

  await owner.sendHello('atc/test');
  await principal.sendHello('atc/test', { principal: 'narrow' });
  await owner.sendRequest('events.read', { from: 'start' });
  await principal.sendRequest('events.read', { from: 'start' });

  const [ownerRead, principalRead] = readEvents.mock.calls.map(([params]) => params.access);

  expect(ownerRead).toBeNull();

  expect([
    principalRead?.canUse({ target: 'box', targetIdentity: 'remote:a' }),
    principalRead?.canUse({ target: 'spare', targetIdentity: 'remote:a' }),
  ]).toStrictEqual([true, false]);
});

test('it returns a stored restart from events.read to the owner connection', async () => {
  const ctx = setupTest();

  const trail = await ctx.createTrail();

  await trail.recordRestart(buildMockRestartResult({ runID: 'run-willow' }));

  startConnectionListener(
    ctx.socketPath,
    buildStubDaemonContext({ readEvents: trail.readEvents, isSessionVisible: () => true }),
  );

  const owner = await openDaemonClient(ctx.socketPath);

  onTestFinished(() => {
    owner.stop();
  });

  await owner.sendHello('atc/test');

  await expect(owner.sendRequest('events.read', { from: 'start' })).resolves.toMatchObject({
    events: [{ kind: 'daemon-restarted', result: { runID: 'run-willow' } }],
  });
});

test('it returns no stored restart from events.read to a principal connection reading from the start', async () => {
  const ctx = setupTest();

  const trail = await ctx.createTrail();

  await trail.recordRestart(buildMockRestartResult({ runID: 'run-maple' }));

  startConnectionListener(
    ctx.socketPath,
    buildStubDaemonContext({
      readEvents: trail.readEvents,
      isSessionVisible: () => true,
      buildTargetAccess: () =>
        buildTargetAccessFromGrants([{ target: 'local', targetIdentity: 'local-pty:test' }]),
    }),
  );

  const principal = await openDaemonClient(ctx.socketPath);

  onTestFinished(() => {
    principal.stop();
  });

  await principal.sendHello('atc/test', { principal: 'narrow' });

  await expect(principal.sendRequest('events.read', { from: 'start' })).resolves.toStrictEqual({
    events: [],
    cursor: expect.toBeString(),
    more: false,
  });
});

test('it answers a method no procedure defines from a principal connection as unknown', async () => {
  const ctx = setupTest();

  startConnectionListener(ctx.socketPath, buildStubDaemonContext());

  const client = await openDaemonClient(ctx.socketPath);

  onTestFinished(() => {
    client.stop();
  });

  await client.sendHello('atc/test', { principal: 'narrow' });

  await expect(client.sendRequest('daemon.nuke', {})).rejects.toMatchObject({
    code: 'unknown_method',
    message: "unknown method 'daemon.nuke'",
  });
});

test('it sends a daemon restart to an owner connection and never to a principal connection', async () => {
  const ctx = setupTest();
  const connections = startConnectionListener(ctx.socketPath, buildStubDaemonContext());

  const owner = await openDaemonClient(ctx.socketPath);
  const principal = await openDaemonClient(ctx.socketPath);

  onTestFinished(() => {
    owner.stop();
    principal.stop();
  });

  const ownerEvents: DaemonEvent[] = [];
  const principalEvents: DaemonEvent[] = [];

  owner.onEvent = (event) => {
    ownerEvents.push(event);
  };

  principal.onEvent = (event) => {
    principalEvents.push(event);
  };

  await owner.sendHello('atc/test');
  await principal.sendHello('atc/test', { principal: 'narrow' });

  const restarted = {
    version: PROTOCOL_V,
    ev: 'DaemonRestarted',
    result: buildMockRestartResult(),
  };

  for (const connection of connections) {
    connection.sendEvent(restarted);
    connection.sendEvent({ version: PROTOCOL_V, ev: 'SessionRemoved', sessionID: 's-after' });
  }

  await waitFor(() => {
    expect(ownerEvents.map((event) => event.ev)).toStrictEqual([
      'DaemonRestarted',
      'SessionRemoved',
    ]);

    expect(principalEvents.map((event) => event.ev)).toContain('SessionRemoved');
  });

  expect(principalEvents.map((event) => event.ev)).toStrictEqual(['SessionRemoved']);
});

// The daemon reads the path a peer request carries as written, so only the canonical path of a
// procedure names it.
test.each([
  ['a trailing slash', '/daemon/quit/', 'unknown_method'],
  ['a doubled leading slash', '//daemon/quit', 'unknown_method'],
  ['a doubled inner slash', '/daemon//quit', 'unknown_method'],
  ['a dot segment', '/daemon/./quit', 'unknown_method'],
  ['a parent segment', '/session/../daemon/quit', 'unknown_method'],
])(
  'it refuses a principal a path to an owner-only procedure written with %s',
  async (_label, path, code) => {
    const ctx = setupTest();
    const quit = mock(() => {});

    startConnectionListener(ctx.socketPath, buildStubDaemonContext({ quitDaemon: quit }));

    const lines: PeerFrame[] = [];

    const raw = await Bun.connect({
      unix: ctx.socketPath,
      socket: {
        data(_socket, buf) {
          const written = buf.toString().split('\n').filter(Boolean);

          lines.push(...written.map((line) => parsePeerFrame(line)));
        },
      },
    });

    onTestFinished(() => {
      raw.end();
    });

    const hello = {
      client: 'atc/test',
      protocol: PROTOCOL_V,
      major: CONTRACT_MAJOR,
      principal: 'narrow',
    };

    raw.write(
      buildPeerRequestLine('1', '/daemon/hello', hello) + buildPeerRequestLine('2', path, {}),
    );

    const refusal: unknown = expect.objectContaining({ code });

    await waitFor(() => {
      expect<unknown[]>(lines).toContainEqual(expect.objectContaining({ id: '2', body: refusal }));
    });

    expect(quit).not.toHaveBeenCalled();
  },
);

test('it serves a TCP peer client whose token and principal check out, its events included', async () => {
  const ctx = setupTest();
  const listed: Readonly<Record<string, boolean>> = { ci: true };
  const tokens: Readonly<Record<string, string>> = { 'tok-good': 'fp-1' };

  const connections = startConnectionListener(
    ctx.socketPath,
    buildStubDaemonContext({
      ackSession: () => true,
      hasListedPrincipal: (principal) => listed[principal] ?? false,
    }),
    {
      verifyHandshake: (presented) => Promise.resolve(tokens[presented ?? ''] ?? null),
      recordFailure: () => {},
      recordRefusedPrincipal: () => {},
    },
  );

  const client = await openDaemonClient(ctx.socketPath);

  onTestFinished(() => {
    client.stop();
  });

  const events: DaemonEvent[] = [];

  client.onEvent = (event) => {
    events.push(event);
  };

  await client.sendHello('atc/test', { token: 'tok-good', principal: 'ci' });

  const answer = await client.sendRequest('session.ack', { session: 's-1' }, 'ci');

  connections[0]?.sendEvent({ version: PROTOCOL_V, ev: 'SessionRemoved', sessionID: 's-gone' });

  await waitFor(() => {
    expect(events).toStrictEqual([{ ev: 'SessionRemoved', sessionID: 's-gone' }]);
  });

  expect(answer).toStrictEqual({});
});

test('it keeps a TCP peer client whose handshake gave no principal subscribed, and serves its requests', async () => {
  const ctx = setupTest();
  const listed: Readonly<Record<string, boolean>> = { ci: true };
  const tokens: Readonly<Record<string, string>> = { 'tok-good': 'fp-1' };

  startConnectionListener(
    ctx.socketPath,
    buildStubDaemonContext({
      ackSession: () => true,
      hasListedPrincipal: (principal) => listed[principal] ?? false,
    }),
    {
      verifyHandshake: (presented) => Promise.resolve(tokens[presented ?? ''] ?? null),
      recordFailure: () => {},
      recordRefusedPrincipal: () => {},
    },
  );

  const client = await openDaemonClient(ctx.socketPath);

  onTestFinished(() => {
    client.stop();
  });

  await client.sendHello('atc/test', { token: 'tok-good' });

  const answer = await client.sendRequest('session.ack', { session: 's-1' }, 'ci');

  expect(answer).toStrictEqual({});
  expect(client.isClosed()).toBeFalse();
});

test.each([
  [
    'a token that does not check out',
    { token: 'tok-wrong', principal: 'ci' },
    'daemon.hello over TCP needs a valid bearer token',
  ],
  ['no token', { principal: 'ci' }, 'daemon.hello over TCP needs a valid bearer token'],
  [
    'a principal the config does not list',
    { token: 'tok-good', principal: 'intruder' },
    "principal 'intruder' is not listed in principals",
  ],
])('it refuses a TCP peer handshake with %s', async (_label, hello, message) => {
  const ctx = setupTest();
  const listed: Readonly<Record<string, boolean>> = { ci: true };
  const tokens: Readonly<Record<string, string>> = { 'tok-good': 'fp-1' };

  startConnectionListener(
    ctx.socketPath,
    buildStubDaemonContext({ hasListedPrincipal: (principal) => listed[principal] ?? false }),
    {
      verifyHandshake: (presented) => Promise.resolve(tokens[presented ?? ''] ?? null),
      recordFailure: () => {},
      recordRefusedPrincipal: () => {},
    },
  );

  const client = await openDaemonClient(ctx.socketPath);

  onTestFinished(() => {
    client.stop();
  });

  await expect(client.sendHello('atc/test', hello)).rejects.toMatchObject({
    code: 'unauthorized',
    message,
  });
});

test('it refuses a TCP peer handshake with a bad token and another contract major with the token refusal and no daemon major', async () => {
  const ctx = setupTest();

  startConnectionListener(ctx.socketPath, buildStubDaemonContext(), {
    verifyHandshake: () => Promise.resolve(null),
    recordFailure: () => {},
    recordRefusedPrincipal: () => {},
  });

  const client = await openDaemonClient(ctx.socketPath);

  onTestFinished(() => {
    client.stop();
  });

  const refused = client.sendHello('atc/test', { token: 'tok-wrong' });

  await expect(refused).rejects.toMatchObject({ code: 'unauthorized' });
  await expect(refused).rejects.toHaveProperty('data', {});
});

test.each([
  ['another contract major', { major: CONTRACT_MAJOR + 1 }],
  ['no contract major', { major: undefined }],
])(
  'it refuses a TCP peer handshake with a good token and %s with protocol_mismatch and the daemon major',
  async (_label, hello) => {
    const ctx = setupTest();

    startConnectionListener(ctx.socketPath, buildStubDaemonContext(), {
      verifyHandshake: () => Promise.resolve('fp-1'),
      recordFailure: () => {},
      recordRefusedPrincipal: () => {},
    });

    const client = await openDaemonClient(ctx.socketPath);

    onTestFinished(() => {
      client.stop();
    });

    await expect(
      client.sendRequest('daemon.hello', {
        client: 'atc/test',
        auth: { scheme: 'bearer', token: 'tok-good' },
        ...hello,
      }),
    ).rejects.toMatchObject({
      code: 'protocol_mismatch',
      data: { daemonProtocol: PROTOCOL_V, daemonMajor: CONTRACT_MAJOR },
    });
  },
);

test.each([
  {
    label: 'no principal',
    method: 'session.ack',
    params: { session: 's-1' },
    as: undefined,
    message: 'a request over TCP must act as a principal with as',
  },
  {
    label: 'a principal the config does not list',
    method: 'session.ack',
    params: { session: 's-1' },
    as: 'intruder',
    message: "principal 'intruder' is not listed in principals",
  },
  ...[
    'daemon.quit',
    'daemon.backup',
    'workspaces.prune',
    'daemon.restarted',
    'fleet.restore',
    'session.auth.revoke',
    'session.auth.rebind',
  ].map((method) => ({
    label: `the owner-only ${method}`,
    method,
    params: {},
    as: 'ci',
    message: `${method} is open to the daemon's owner only`,
  })),
])('it refuses a TCP peer request that acts as $label', async (row) => {
  const ctx = setupTest();
  const listed: Readonly<Record<string, boolean>> = { ci: true };
  const tokens: Readonly<Record<string, string>> = { 'tok-good': 'fp-1' };

  startConnectionListener(
    ctx.socketPath,
    buildStubDaemonContext({ hasListedPrincipal: (principal) => listed[principal] ?? false }),
    {
      verifyHandshake: (presented) => Promise.resolve(tokens[presented ?? ''] ?? null),
      recordFailure: () => {},
      recordRefusedPrincipal: () => {},
    },
  );

  const client = await openDaemonClient(ctx.socketPath);

  onTestFinished(() => {
    client.stop();
  });

  await client.sendHello('atc/test', { token: 'tok-good', principal: 'ci' });

  await expect(client.sendRequest(row.method, row.params, row.as)).rejects.toMatchObject({
    code: 'unauthorized',
    message: row.message,
  });
});

test.each([
  { method: 'daemon.ping', answer: {} },
  { method: 'session.list', answer: { sessions: [] } },
  { method: 'fleet.list', answer: { fleet: [] } },
  { method: 'session.detach', answer: {} },
  { method: 'dirs.list', answer: { dirs: [] } },
  { method: 'events.read', answer: { events: [], cursor: expect.toBeString(), more: false } },
])('it answers a TCP peer request for $method from a listed principal', async (row) => {
  const ctx = setupTest();
  const tokens: Readonly<Record<string, string>> = { 'tok-good': 'fp-1' };

  startConnectionListener(
    ctx.socketPath,
    buildStubDaemonContext({
      hasListedPrincipal: (principal) => principal === 'ci',
      readSpawnDirs: () => Promise.resolve([]),
      readEvents: () => Promise.resolve({ events: [], more: false }),
      isSessionVisible: () => true,
    }),
    {
      verifyHandshake: (presented) => Promise.resolve(tokens[presented ?? ''] ?? null),
      recordFailure: () => {},
      recordRefusedPrincipal: () => {},
    },
  );

  const client = await openDaemonClient(ctx.socketPath);

  onTestFinished(() => {
    client.stop();
  });

  await client.sendHello('atc/test', { token: 'tok-good' });

  await expect(client.sendRequest(row.method, {}, 'ci')).resolves.toStrictEqual(row.answer);
});

test('it answers a TCP peer request for agents.list from a listed principal with the agents its access reaches', async () => {
  const ctx = setupTest();
  const tokens: Readonly<Record<string, string>> = { 'tok-good': 'fp-1' };

  startConnectionListener(
    ctx.socketPath,
    buildStubDaemonContext({
      hasListedPrincipal: (principal) => principal === 'ci',
      findTargetIdentity: () => 'local-pty:test',
      buildTargetAccess: () =>
        buildTargetAccessFromGrants([{ target: 'local', targetIdentity: 'local-pty:test' }]),
      collectAgents: () =>
        buildMockAgentList({
          agents: [buildMockAgentEntry({ spawnTargets: ['local', 'box'] })],
          targets: [buildMockTargetEntry({ id: 'local' }), buildMockTargetEntry({ id: 'box' })],
        }),
    }),
    {
      verifyHandshake: (presented) => Promise.resolve(tokens[presented ?? ''] ?? null),
      recordFailure: () => {},
      recordRefusedPrincipal: () => {},
    },
  );

  const client = await openDaemonClient(ctx.socketPath);

  onTestFinished(() => {
    client.stop();
  });

  await client.sendHello('atc/test', { token: 'tok-good' });

  await expect(client.sendRequest('agents.list', {}, 'ci')).resolves.toMatchObject({
    agents: [{ id: 'claude', spawnTargets: ['local'] }],
    targets: [{ id: 'local' }],
  });
});

test.each([
  ['sources.list', 'bad_args'],
  ['sources.interpret', 'bad_args'],
  ['git.probe', 'bad_args'],
  ['session.spawn', 'bad_args'],
  ['session.kill', 'no_such_session'],
  ['session.ack', 'no_such_session'],
  ['session.forget', 'no_such_session'],
  ['session.resumeCommand', 'no_such_session'],
  ['session.update', 'no_such_session'],
  ['session.attach', 'no_such_session'],
  ['session.input', 'no_such_session'],
  ['session.submit', 'no_such_session'],
  ['session.resize', 'bad_args'],
  ['session.screen', 'no_such_session'],
  ['session.menu', 'no_such_session'],
  ['session.choose', 'bad_args'],
  ['session.eject', 'no_such_session'],
  ['session.adopt', 'no_such_session'],
  ['permission.respond', 'bad_args'],
  ['session.get', 'no_such_session'],
  ['session.read', 'no_such_session'],
  ['session.readFull', 'no_such_session'],
  ['session.export', 'no_such_session'],
  ['session.message', 'bad_args'],
  ['session.tap', 'no_such_session'],
  ['message.get', 'bad_args'],
  ['note.get', 'bad_args'],
  ['answer.get', 'bad_args'],
  ['message.ack', 'bad_args'],
  ['notice.ack', 'bad_args'],
])(
  'it admits %s over TCP from a listed principal, which answers it with %s',
  async (method, code) => {
    const ctx = setupTest();
    const tokens: Readonly<Record<string, string>> = { 'tok-good': 'fp-1' };

    startConnectionListener(
      ctx.socketPath,
      buildStubDaemonContext({
        hasListedPrincipal: (principal) => principal === 'ci',
        canSeeSession: () => false,
      }),
      {
        verifyHandshake: (presented) => Promise.resolve(tokens[presented ?? ''] ?? null),
        recordFailure: () => {},
        recordRefusedPrincipal: () => {},
      },
    );

    const client = await openDaemonClient(ctx.socketPath);

    onTestFinished(() => {
      client.stop();
    });

    await client.sendHello('atc/test', { token: 'tok-good' });

    await expect(client.sendRequest(method, {}, 'ci')).rejects.toMatchObject({ code });
  },
);

test('it stops a subscription that its peer cancels, and takes the next one', async () => {
  const peer = buildStubPeerSocket();
  const conn = createDaemonConnection(peer.socket, buildStubDaemonContext());
  const hello = { client: 'atc/test', protocol: PROTOCOL_V, major: CONTRACT_MAJOR };

  conn.applyChunk(
    buildPeerRequestLine('1', '/daemon/hello', hello) +
      buildPeerRequestLine('2', '/events/subscribe', {}),
  );

  await peer.waitForAnswer('2');

  conn.applyChunk(
    `{"id":"2","kind":"cancel"}\n${buildPeerRequestLine('3', '/events/subscribe', {})}`,
  );

  const answered = await peer.waitForAnswer('3');

  conn.sendEvent({ version: PROTOCOL_V, ev: 'SessionRemoved', sessionID: toSessionID('s-1') });

  await waitFor(() => {
    expect(peer.collectFrames()).toContainEqual({
      kind: 'event',
      id: '3',
      event: 'message',
      data: { ev: 'SessionRemoved', sessionID: 's-1' },
    });
  });

  expect([
    answered.status,
    peer.collectFrames().filter((frame) => frame.kind === 'event' && frame.id === '2'),
  ]).toStrictEqual([200, []]);
});

test('it takes a subscription after one that its peer cancelled in the chunk that asked for it', async () => {
  const peer = buildStubPeerSocket();
  const conn = createDaemonConnection(peer.socket, buildStubDaemonContext());
  const hello = { client: 'atc/test', protocol: PROTOCOL_V, major: CONTRACT_MAJOR };

  conn.applyChunk(buildPeerRequestLine('1', '/daemon/hello', hello));

  await peer.waitForAnswer('1');

  conn.applyChunk(
    `${buildPeerRequestLine('2', '/events/subscribe', {})}{"id":"2","kind":"cancel"}\n${buildPeerRequestLine('3', '/events/subscribe', {})}`,
  );

  const answered = await peer.waitForAnswer('3');

  expect(answered).toMatchObject({ status: 200 });
});

test('it closes a peer client whose event handler throws, with the reason', async () => {
  const ctx = setupTest();
  const connections = startConnectionListener(ctx.socketPath, buildStubDaemonContext());

  const client = await openDaemonClient(ctx.socketPath);

  onTestFinished(() => {
    client.stop();
  });

  client.onEvent = () => {
    throw new Error('the screen is gone');
  };

  await client.sendHello('atc/test');

  connections[0]?.sendEvent({ version: PROTOCOL_V, ev: 'SessionRemoved', sessionID: 's-gone' });

  await waitFor(() => {
    expect(client.isClosed()).toBeTrue();
  });

  await expect(client.sendRequest('daemon.ping')).rejects.toMatchObject({
    code: 'internal',
    message: 'the event subscription failed: the screen is gone',
  });
});

test('it holds a peer subscription back while the socket takes nothing, then reports the output it dropped', async () => {
  const peer = buildStubPeerSocket();
  const resyncs: SessionID[] = [];

  const conn = createDaemonConnection(
    peer.socket,
    buildStubDaemonContext({
      queueBytes: 512,
      resyncClient: (sessionID) => {
        resyncs.push(sessionID);

        return Promise.resolve();
      },
    }),
  );

  const hello = { client: 'atc/test', protocol: PROTOCOL_V, major: CONTRACT_MAJOR };

  conn.applyChunk(
    buildPeerRequestLine('1', '/daemon/hello', hello) +
      buildPeerRequestLine('2', '/events/subscribe', {}),
  );

  await waitFor(() => {
    expect(peer.collectFrames().map((frame) => frame.id)).toContain('1');
  });

  peer.setAccepting(false);

  conn.sendOutput(
    toSessionID('s1'),
    { version: PROTOCOL_V, ev: 'SessionOutput', sessionID: 's1', seq: 1, data: 'a'.repeat(300) },
    300,
  );

  conn.sendOutput(
    toSessionID('s1'),
    { version: PROTOCOL_V, ev: 'SessionOutput', sessionID: 's1', seq: 2, data: 'b'.repeat(300) },
    300,
  );

  conn.sendOutput(
    toSessionID('s1'),
    { version: PROTOCOL_V, ev: 'SessionOutput', sessionID: 's1', seq: 3, data: 'c'.repeat(300) },
    300,
  );

  peer.setAccepting(true);
  conn.drain();

  await waitFor(() => {
    expect(resyncs).toStrictEqual([toSessionID('s1')]);
  });

  expect(JSON.stringify(peer.collectFrames())).toInclude('"ev":"SessionDesync"');
  expect(peer.hasEnded()).toBeFalse();
});

test('it delivers output again after the dropped output is reported', async () => {
  const peer = buildStubPeerSocket();
  const resyncs: SessionID[] = [];

  const conn = createDaemonConnection(
    peer.socket,
    buildStubDaemonContext({
      queueBytes: 512,
      resyncClient: (sessionID) => {
        resyncs.push(sessionID);

        return Promise.resolve();
      },
    }),
  );

  const hello = { client: 'atc/test', protocol: PROTOCOL_V, major: CONTRACT_MAJOR };

  conn.applyChunk(
    buildPeerRequestLine('1', '/daemon/hello', hello) +
      buildPeerRequestLine('2', '/events/subscribe', {}),
  );

  await waitFor(() => {
    expect(peer.collectFrames().map((frame) => frame.id)).toContain('1');
  });

  peer.setAccepting(false);

  conn.sendOutput(
    toSessionID('s1'),
    { version: PROTOCOL_V, ev: 'SessionOutput', sessionID: 's1', seq: 1, data: 'a'.repeat(300) },
    300,
  );

  conn.sendOutput(
    toSessionID('s1'),
    { version: PROTOCOL_V, ev: 'SessionOutput', sessionID: 's1', seq: 2, data: 'b'.repeat(300) },
    300,
  );

  conn.sendOutput(
    toSessionID('s1'),
    { version: PROTOCOL_V, ev: 'SessionOutput', sessionID: 's1', seq: 3, data: 'c'.repeat(300) },
    300,
  );

  peer.setAccepting(true);
  conn.drain();

  await waitFor(() => {
    expect(resyncs).toStrictEqual([toSessionID('s1')]);
  });

  conn.sendOutput(
    toSessionID('s1'),
    { version: PROTOCOL_V, ev: 'SessionOutput', sessionID: 's1', seq: 4, data: 'z'.repeat(300) },
    300,
  );

  await waitFor(() => {
    expect(JSON.stringify(peer.collectFrames())).toInclude('z'.repeat(300));
  });

  expect(JSON.stringify(peer.collectFrames())).not.toInclude('c'.repeat(300));
});

test('it reports no dropped output while the socket still takes nothing', async () => {
  const peer = buildStubPeerSocket();
  const resyncs: SessionID[] = [];

  const conn = createDaemonConnection(
    peer.socket,
    buildStubDaemonContext({
      queueBytes: 512,
      resyncClient: (sessionID) => {
        resyncs.push(sessionID);

        return Promise.resolve();
      },
    }),
  );

  const hello = { client: 'atc/test', protocol: PROTOCOL_V, major: CONTRACT_MAJOR };

  conn.applyChunk(
    buildPeerRequestLine('1', '/daemon/hello', hello) +
      buildPeerRequestLine('2', '/events/subscribe', {}),
  );

  await waitFor(() => {
    expect(peer.collectFrames().map((frame) => frame.id)).toContain('1');
  });

  peer.setAccepting(false);

  conn.sendOutput(
    toSessionID('s1'),
    { version: PROTOCOL_V, ev: 'SessionOutput', sessionID: 's1', seq: 1, data: 'a'.repeat(300) },
    300,
  );

  conn.sendOutput(
    toSessionID('s1'),
    { version: PROTOCOL_V, ev: 'SessionOutput', sessionID: 's1', seq: 2, data: 'b'.repeat(300) },
    300,
  );

  conn.sendOutput(
    toSessionID('s1'),
    { version: PROTOCOL_V, ev: 'SessionOutput', sessionID: 's1', seq: 3, data: 'c'.repeat(300) },
    300,
  );

  await waitFor(() => {
    expect(peer.countRefusedWrites()).toBeGreaterThan(0);
  });

  conn.drain();

  expect(JSON.stringify(peer.collectFrames())).not.toInclude('SessionDesync');
  expect(resyncs).toStrictEqual([]);
  expect(peer.hasEnded()).toBeFalse();
});

test('it sends a principal no output of a session whose tree left its view, a resync included', async () => {
  const peer = buildStubPeerSocket();
  const resyncs: SessionID[] = [];
  let visible = true;

  const conn = createDaemonConnection(
    peer.socket,
    buildStubDaemonContext({
      queueBytes: 512,
      canSeeSession: () => visible,
      resyncClient: (sessionID) => {
        resyncs.push(sessionID);

        return Promise.resolve();
      },
    }),
  );

  const hello = {
    client: 'atc/test',
    protocol: PROTOCOL_V,
    major: CONTRACT_MAJOR,
    principal: 'narrow',
  };

  conn.applyChunk(
    buildPeerRequestLine('1', '/daemon/hello', hello) +
      buildPeerRequestLine('2', '/events/subscribe', {}),
  );

  await waitFor(() => {
    expect(peer.collectFrames().map((frame) => frame.id)).toContain('1');
  });

  conn.sendEvent({
    version: PROTOCOL_V,
    ev: 'SessionResized',
    sessionID: 's1',
    cols: 80,
    rows: 24,
  });

  await waitFor(() => {
    expect(JSON.stringify(peer.collectFrames())).toInclude('SessionResized');
  });

  peer.setAccepting(false);

  conn.sendOutput(
    toSessionID('s1'),
    { version: PROTOCOL_V, ev: 'SessionOutput', sessionID: 's1', seq: 1, data: 'a'.repeat(300) },
    300,
  );

  conn.sendOutput(
    toSessionID('s1'),
    { version: PROTOCOL_V, ev: 'SessionOutput', sessionID: 's1', seq: 2, data: 'b'.repeat(300) },
    300,
  );

  conn.sendOutput(
    toSessionID('s1'),
    { version: PROTOCOL_V, ev: 'SessionOutput', sessionID: 's1', seq: 3, data: 'c'.repeat(300) },
    300,
  );

  visible = false;

  conn.sendEvent({
    version: PROTOCOL_V,
    ev: 'SessionResized',
    sessionID: 's1',
    cols: 80,
    rows: 24,
  });

  conn.sendOutput(
    toSessionID('s1'),
    {
      version: PROTOCOL_V,
      ev: 'SessionOutput',
      sessionID: 's1',
      seq: 4,
      data: 'secret'.repeat(40),
    },
    240,
  );

  peer.setAccepting(true);
  conn.drain();

  await waitFor(() => {
    expect(JSON.stringify(peer.collectFrames())).toInclude('SessionRemoved');
  });

  conn.sendOutput(
    toSessionID('s1'),
    {
      version: PROTOCOL_V,
      ev: 'SessionOutput',
      sessionID: 's1',
      seq: 5,
      data: 'secret'.repeat(40),
    },
    240,
  );

  conn.drain();

  expect(JSON.stringify(peer.collectFrames())).not.toInclude('secret');
  expect(JSON.stringify(peer.collectFrames())).not.toInclude('SessionDesync');
  expect(resyncs).toStrictEqual([]);
});

test('it drops the held output of a session that leaves the view and sends its removal after the output sent before', async () => {
  const peer = buildStubPeerSocket();
  let visible = true;

  const conn = createDaemonConnection(
    peer.socket,
    buildStubDaemonContext({ canSeeSession: () => visible }),
  );

  const hello = {
    client: 'atc/test',
    protocol: PROTOCOL_V,
    major: CONTRACT_MAJOR,
    principal: 'narrow',
  };

  conn.applyChunk(
    buildPeerRequestLine('1', '/daemon/hello', hello) +
      buildPeerRequestLine('2', '/events/subscribe', {}),
  );

  await waitFor(() => {
    expect(peer.collectFrames().map((frame) => frame.id)).toContain('1');
  });

  conn.sendEvent({
    version: PROTOCOL_V,
    ev: 'SessionResized',
    sessionID: 's1',
    cols: 80,
    rows: 24,
  });

  conn.sendOutput(
    toSessionID('s1'),
    { version: PROTOCOL_V, ev: 'SessionOutput', sessionID: 's1', seq: 1, data: 'before-hold' },
    11,
  );

  await waitFor(() => {
    expect(JSON.stringify(peer.collectFrames())).toInclude('before-hold');
  });

  peer.setAccepting(false);

  for (const [seq, data] of [
    [2, 'held-one'],
    [3, 'held-two'],
    [4, 'held-three'],
  ] as const) {
    conn.sendOutput(
      toSessionID('s1'),
      { version: PROTOCOL_V, ev: 'SessionOutput', sessionID: 's1', seq, data },
      data.length,
    );
  }

  visible = false;

  conn.sendEvent({
    version: PROTOCOL_V,
    ev: 'SessionResized',
    sessionID: 's1',
    cols: 80,
    rows: 24,
  });

  peer.setAccepting(true);
  conn.drain();

  await waitFor(() => {
    expect(JSON.stringify(peer.collectFrames())).toInclude('SessionRemoved');
  });

  const written = JSON.stringify(peer.collectFrames());

  expect(written).not.toInclude('held-two');
  expect(written).not.toInclude('held-three');
  expect(written.indexOf('before-hold')).toBeLessThan(written.indexOf('SessionRemoved'));
});

test('it sends a connection that binds a viewer only the output its principal and the viewer may both see', async () => {
  const ctx = setupTest();

  const tree = [
    { id: toSessionID('s-box'), parent: null, target: 'box', targetIdentity: 'remote:a' },
    { id: toSessionID('s-spare'), parent: null, target: 'spare', targetIdentity: 'remote:a' },
    { id: toSessionID('s-marker'), parent: null, target: 'box', targetIdentity: 'remote:a' },
  ];

  const grants = new Map([
    [
      'wide',
      [
        { target: 'box', targetIdentity: 'remote:a' },
        { target: 'spare', targetIdentity: 'remote:a' },
      ],
    ],
    ['panel', [{ target: 'box', targetIdentity: 'remote:a' }]],
  ]);

  const connections = startConnectionListener(
    ctx.socketPath,
    buildStubDaemonContext({
      buildTargetAccess: (principal) => buildTargetAccessFromGrants(grants.get(principal) ?? []),
      canSeeSession: (id, access) => isTreeInReach(tree, id, access),
    }),
  );

  const client = await openDaemonClient(ctx.socketPath);

  onTestFinished(() => {
    client.stop();
  });

  const events: DaemonEvent[] = [];

  client.onEvent = (event) => {
    events.push(event);
  };

  await client.sendHello('atc/test', { principal: 'wide', viewer: 'panel' });

  for (const id of ['s-spare', 's-box', 's-marker']) {
    connections[0]?.sendOutput(
      toSessionID(id),
      { version: PROTOCOL_V, ev: 'SessionOutput', sessionID: id, seq: 1, data: id },
      id.length,
    );
  }

  await waitFor(() => {
    expect(events).toPartiallyContain({ sessionID: 's-marker' });
  });

  expect(events).toStrictEqual([
    { ev: 'SessionOutput', sessionID: 's-box', seq: 1, data: 's-box' },
    { ev: 'SessionOutput', sessionID: 's-marker', seq: 1, data: 's-marker' },
  ]);
});

test('it sends a connection that binds no viewer the output of every session its principal may see', async () => {
  const ctx = setupTest();

  const tree = [
    { id: toSessionID('s-box'), parent: null, target: 'box', targetIdentity: 'remote:a' },
    { id: toSessionID('s-spare'), parent: null, target: 'spare', targetIdentity: 'remote:a' },
  ];

  const grants = new Map([
    [
      'wide',
      [
        { target: 'box', targetIdentity: 'remote:a' },
        { target: 'spare', targetIdentity: 'remote:a' },
      ],
    ],
  ]);

  const connections = startConnectionListener(
    ctx.socketPath,
    buildStubDaemonContext({
      buildTargetAccess: (principal) => buildTargetAccessFromGrants(grants.get(principal) ?? []),
      canSeeSession: (id, access) => isTreeInReach(tree, id, access),
    }),
  );

  const client = await openDaemonClient(ctx.socketPath);

  onTestFinished(() => {
    client.stop();
  });

  const events: DaemonEvent[] = [];

  client.onEvent = (event) => {
    events.push(event);
  };

  await client.sendHello('atc/test', { principal: 'wide' });

  for (const id of ['s-spare', 's-box']) {
    connections[0]?.sendOutput(
      toSessionID(id),
      { version: PROTOCOL_V, ev: 'SessionOutput', sessionID: id, seq: 1, data: id },
      id.length,
    );
  }

  await waitFor(() => {
    expect(events).toStrictEqual([
      { ev: 'SessionOutput', sessionID: 's-spare', seq: 1, data: 's-spare' },
      { ev: 'SessionOutput', sessionID: 's-box', seq: 1, data: 's-box' },
    ]);
  });
});

test('it refuses a handshake on the local socket that gives a viewer without a principal', async () => {
  const ctx = setupTest();

  startConnectionListener(ctx.socketPath, buildStubDaemonContext({}));

  const client = await openDaemonClient(ctx.socketPath);

  onTestFinished(() => {
    client.stop();
  });

  await expect(client.sendHello('atc/test', { viewer: 'panel' })).rejects.toMatchObject({
    code: 'bad_args',
    message: 'daemon.hello viewer needs a principal',
  });
});

test.each([
  [
    'a code the contract declares',
    new AtcError('no_such_session', "no session 's-2'"),
    { defined: true, code: 'no_such_session', message: "no session 's-2'", data: {} },
  ],
  [
    'an error that is no atc error',
    new TypeError('the store is closed'),
    { defined: true, code: 'internal', message: 'the store is closed' },
  ],
  [
    'an error whose code the contract does not declare',
    Object.assign(new Error('no such file'), { code: 'ENOENT' }),
    { defined: true, code: 'internal', message: 'no such file' },
  ],
])(
  'it answers a peer request whose procedure throws %s with status 500',
  async (_label, thrown, body) => {
    const peer = buildStubPeerSocket();

    const conn = createDaemonConnection(
      peer.socket,
      buildStubDaemonContext({
        ackSession: () => {
          throw thrown;
        },
      }),
    );

    const hello = { client: 'atc/test', protocol: PROTOCOL_V, major: CONTRACT_MAJOR };

    conn.applyChunk(
      buildPeerRequestLine('1', '/daemon/hello', hello) +
        buildPeerRequestLine('2', '/session/ack', { session: 's-2' }),
    );

    const answered = await peer.waitForAnswer('2');

    expect(answered).toStrictEqual({ status: 500, headers: {}, body });
  },
);

test('it answers internal when a procedure returns an answer outside its contract', async () => {
  const peer = buildStubPeerSocket();

  const conn = createDaemonConnection(
    peer.socket,
    buildStubDaemonContext({ writeStateBackup: () => Promise.resolve(Number.NaN) }),
  );

  const hello = { client: 'atc/test', protocol: PROTOCOL_V, major: CONTRACT_MAJOR };

  conn.applyChunk(
    buildPeerRequestLine('1', '/daemon/hello', hello) +
      buildPeerRequestLine('2', '/daemon/backup', { path: '/backup.db' }),
  );

  const refusal: unknown = expect.objectContaining({
    code: 'internal',
    message: expect.toStartWith('Output validation failed: '),
  });

  await waitFor(() => {
    expect<unknown[]>(peer.collectFrames()).toContainEqual(
      expect.objectContaining({ id: '2', body: refusal }),
    );
  });
});

test.each([
  ['an answer', '/daemon/ping'],
  ['an error answer', '/no/such/method'],
])('it ends the connection when %s overflows the outbound queue', async (_label, path) => {
  const peer = buildStubPeerSocket();
  const conn = createDaemonConnection(peer.socket, buildStubDaemonContext({ queueBytes: 16 }));
  const hello = { client: 'atc/test', protocol: PROTOCOL_V, major: CONTRACT_MAJOR };

  conn.applyChunk(buildPeerRequestLine('1', '/daemon/hello', hello));

  await waitFor(() => {
    expect(peer.collectFrames().map((frame) => frame.id)).toContain('1');
  });

  peer.setAccepting(false);
  conn.applyChunk(buildPeerRequestLine('2', path, {}) + buildPeerRequestLine('3', path, {}));

  await waitFor(() => {
    expect(peer.hasEnded()).toBeTrue();
  });
});

test('it ends a connection that sends a line-protocol request, without an answer', () => {
  const peer = buildStubPeerSocket();
  const conn = createDaemonConnection(peer.socket, buildStubDaemonContext());

  conn.applyChunk('{"v":5,"id":1,"m":"daemon.hello","p":{"client":"atc/old"}}\n');

  expect(peer.hasEnded()).toBeTrue();
  expect(peer.collectFrames()).toStrictEqual([]);
});

test('it ends a connection whose first line is an oRPC 1 frame and logs that its client is likely older', () => {
  const peer = buildStubPeerSocket();
  const recorder = buildStubLog();
  const conn = createDaemonConnection(peer.socket, buildStubDaemonContext({ log: recorder.log }));

  conn.applyChunk('{"i":"1","p":{"u":"orpc:/daemon/hello","b":{"json":{"client":"atc/old"}}}}\n');

  expect([peer.hasEnded(), peer.collectFrames(), recorder.lines]).toStrictEqual([
    true,
    [],
    [
      'atc daemon: closed a connection whose first line is no peer message; its client is likely older than this daemon',
    ],
  ]);
});

test('it logs nothing for a TCP connection whose first line is no peer message', () => {
  const peer = buildStubPeerSocket();
  const recorder = buildStubLog();

  const conn = createDaemonConnection(peer.socket, buildStubDaemonContext({ log: recorder.log }), {
    verifyHandshake: () => Promise.resolve('fp-1'),
    recordFailure: () => {},
    recordRefusedPrincipal: () => {},
  });

  conn.applyChunk('{"i":"1","p":{"u":"orpc:/daemon/hello"}}\n');

  expect([peer.hasEnded(), recorder.lines]).toStrictEqual([true, []]);
});

test('it logs nothing for a line that is no peer message after the first', async () => {
  const peer = buildStubPeerSocket();
  const recorder = buildStubLog();
  const conn = createDaemonConnection(peer.socket, buildStubDaemonContext({ log: recorder.log }));
  const hello = { client: 'atc/test', protocol: PROTOCOL_V, major: CONTRACT_MAJOR };

  conn.applyChunk(buildPeerRequestLine('1', '/daemon/hello', hello));

  await peer.waitForAnswer('1');

  conn.applyChunk('not a peer message\n');

  expect([peer.hasEnded(), recorder.lines]).toStrictEqual([true, []]);
});

test('it records a line-protocol request before a TCP handshake as an unexpected line', () => {
  const peer = buildStubPeerSocket();
  const recordFailure = mock(() => {});

  const conn = createDaemonConnection(peer.socket, buildStubDaemonContext(), {
    verifyHandshake: () => Promise.resolve('fp-1'),
    recordFailure,
    recordRefusedPrincipal: () => {},
  });

  conn.applyChunk('{"v":5,"id":1,"m":"daemon.hello","p":{"client":"atc/old"}}\n');

  expect(recordFailure).toHaveBeenCalledExactlyOnceWith('unexpected_line');
  expect(peer.hasEnded()).toBeTrue();
  expect(peer.collectFrames()).toStrictEqual([]);
});

test('it ends a connection that sends a line over the size cap, without an answer', () => {
  const peer = buildStubPeerSocket();
  const conn = createDaemonConnection(peer.socket, buildStubDaemonContext());

  conn.applyChunk('x'.repeat(MAX_LINE + 1));

  expect(peer.hasEnded()).toBeTrue();
  expect(peer.collectFrames()).toStrictEqual([]);
});

test('it records a line over the size cap before a TCP handshake as too long', () => {
  const peer = buildStubPeerSocket();
  const recordFailure = mock(() => {});

  const conn = createDaemonConnection(peer.socket, buildStubDaemonContext(), {
    verifyHandshake: () => Promise.resolve('fp-1'),
    recordFailure,
    recordRefusedPrincipal: () => {},
  });

  conn.applyChunk('x'.repeat(MAX_LINE + 1));

  expect(recordFailure).toHaveBeenCalledExactlyOnceWith('line_too_long');
  expect(peer.hasEnded()).toBeTrue();
});

test.each([
  {
    label: 'a handshake',
    path: '/daemon/hello',
    body: { client: 'atc/test', protocol: PROTOCOL_V, major: CONTRACT_MAJOR },
    answer: { daemon: 'atc/test' },
    ends: false,
  },
  {
    label: 'a request',
    path: '/daemon/ping',
    body: {},
    answer: { code: 'unauthorized', message: 'daemon.hello must be the first request' },
    ends: true,
  },
  {
    label: 'a path that names no procedure',
    path: '/daemon/ping/',
    body: {},
    answer: { code: 'unknown_method' },
    ends: true,
  },
])('it answers $label on a peer connection that awaits its handshake', async (row) => {
  const peer = buildStubPeerSocket();
  const conn = createDaemonConnection(peer.socket, buildStubDaemonContext());

  conn.applyChunk(buildPeerRequestLine('9', row.path, row.body));

  const expected: unknown = expect.objectContaining(row.answer);

  await waitFor(() => {
    expect<unknown[]>(peer.collectFrames()).toContainEqual(
      expect.objectContaining({ id: '9', body: expected }),
    );
  });

  await waitFor(() => {
    expect(peer.hasEnded()).toBe(row.ends);
  });
});

test('it drops an event sent to a peer connection that awaits its handshake', async () => {
  const peer = buildStubPeerSocket();
  const conn = createDaemonConnection(peer.socket, buildStubDaemonContext());

  conn.sendEvent({ version: PROTOCOL_V, ev: 'SessionRemoved', sessionID: 's-early' });

  const hello = { client: 'atc/test', protocol: PROTOCOL_V, major: CONTRACT_MAJOR };

  conn.applyChunk(
    buildPeerRequestLine('1', '/daemon/hello', hello) +
      buildPeerRequestLine('2', '/events/subscribe', {}),
  );

  await waitFor(() => {
    expect(peer.collectFrames().map((frame) => frame.id)).toContain('1');
  });

  conn.sendEvent({ version: PROTOCOL_V, ev: 'SessionRemoved', sessionID: 's-late' });

  await waitFor(() => {
    expect(JSON.stringify(peer.collectFrames())).toInclude('s-late');
  });

  expect(JSON.stringify(peer.collectFrames())).not.toInclude('s-early');
});

test('it ends a peer connection disposed while it awaits its handshake, and answers nothing after', () => {
  const peer = buildStubPeerSocket();
  const conn = createDaemonConnection(peer.socket, buildStubDaemonContext());

  conn.dispose();

  const hello = { client: 'atc/test', protocol: PROTOCOL_V, major: CONTRACT_MAJOR };

  conn.applyChunk(buildPeerRequestLine('1', '/daemon/hello', hello));

  expect(peer.hasEnded()).toBeTrue();
  expect(peer.collectFrames()).toStrictEqual([]);
});

test('it refuses a second handshake at once while the first is pending, and keeps the connection', async () => {
  const peer = buildStubPeerSocket();
  const held = Promise.withResolvers<string>();
  const load = mock(() => held.promise);

  const conn = createDaemonConnection(
    peer.socket,
    buildStubDaemonContext({ loadLastUsedAgent: load }),
  );

  const hello = { client: 'atc/test', protocol: PROTOCOL_V, major: CONTRACT_MAJOR };

  conn.applyChunk(buildPeerRequestLine('1', '/daemon/hello', hello));

  await waitFor(() => {
    expect(load).toHaveBeenCalledOnce();
  });

  conn.applyChunk(buildPeerRequestLine('9', '/daemon/hello', hello));

  const refusal: unknown = expect.objectContaining({
    code: 'unauthorized',
    message: 'a connection takes one handshake',
  });

  await waitFor(() => {
    expect<unknown[]>(peer.collectFrames()).toContainEqual(
      expect.objectContaining({ id: '9', body: refusal }),
    );
  });

  held.resolve('claude');

  await waitFor(() => {
    expect(peer.collectFrames().map((frame) => frame.id)).toContain('1');
  });

  expect(peer.hasEnded()).toBeFalse();
});

test('it holds a peer request back until a pending handshake passes', async () => {
  const peer = buildStubPeerSocket();
  const held = Promise.withResolvers<string>();
  const load = mock(() => held.promise);
  const ack = mock(() => true);

  const conn = createDaemonConnection(
    peer.socket,
    buildStubDaemonContext({ loadLastUsedAgent: load, ackSession: ack }),
  );

  const hello = { client: 'atc/test', protocol: PROTOCOL_V, major: CONTRACT_MAJOR };

  conn.applyChunk(buildPeerRequestLine('1', '/daemon/hello', hello));

  await waitFor(() => {
    expect(load).toHaveBeenCalledOnce();
  });

  conn.applyChunk(
    buildPeerRequestLine('9', '/session/ack', { session: 's-1' }) +
      buildPeerRequestLine('8', '/daemon/hello', hello),
  );

  await waitFor(() => {
    expect(peer.collectFrames().map((frame) => frame.id)).toContain('8');
  });

  const heldFrames = peer.collectFrames().map((frame) => frame.id);
  const heldAcks = ack.mock.calls.length;

  held.resolve('claude');

  await waitFor(() => {
    expect(peer.collectFrames().map((frame) => frame.id)).toIncludeAllMembers(['1', '9']);
  });

  expect(heldFrames).toStrictEqual(['8']);
  expect(heldAcks).toBe(0);
  expect(ack).toHaveBeenCalledExactlyOnceWith(toSessionID('s-1'));
});

test('it answers a path that names no procedure while the handshake is pending, and keeps the connection', async () => {
  const peer = buildStubPeerSocket();
  const held = Promise.withResolvers<string>();
  const load = mock(() => held.promise);

  const conn = createDaemonConnection(
    peer.socket,
    buildStubDaemonContext({ loadLastUsedAgent: load }),
  );

  const hello = { client: 'atc/test', protocol: PROTOCOL_V, major: CONTRACT_MAJOR };

  conn.applyChunk(buildPeerRequestLine('1', '/daemon/hello', hello));

  await waitFor(() => {
    expect(load).toHaveBeenCalledOnce();
  });

  conn.applyChunk(buildPeerRequestLine('9', '/daemon/ping/', {}));

  const refusal: unknown = expect.objectContaining({ code: 'unknown_method' });

  await waitFor(() => {
    expect<unknown[]>(peer.collectFrames()).toContainEqual(
      expect.objectContaining({ id: '9', body: refusal }),
    );
  });

  held.resolve('claude');

  await waitFor(() => {
    expect(peer.collectFrames().map((frame) => frame.id)).toContain('1');
  });

  expect(peer.hasEnded()).toBeFalse();
});

test('it drops an event sent to a peer connection while its handshake is pending', async () => {
  const peer = buildStubPeerSocket();
  const held = Promise.withResolvers<string>();
  const load = mock(() => held.promise);

  const conn = createDaemonConnection(
    peer.socket,
    buildStubDaemonContext({ loadLastUsedAgent: load }),
  );

  const hello = { client: 'atc/test', protocol: PROTOCOL_V, major: CONTRACT_MAJOR };

  conn.applyChunk(
    buildPeerRequestLine('1', '/daemon/hello', hello) +
      buildPeerRequestLine('2', '/events/subscribe', {}),
  );

  await waitFor(() => {
    expect(load).toHaveBeenCalledOnce();
  });

  conn.sendEvent({ version: PROTOCOL_V, ev: 'SessionRemoved', sessionID: 's-early' });
  held.resolve('claude');

  await waitFor(() => {
    expect(peer.collectFrames().map((frame) => frame.id)).toContain('1');
  });

  conn.sendEvent({ version: PROTOCOL_V, ev: 'SessionRemoved', sessionID: 's-late' });

  await waitFor(() => {
    expect(JSON.stringify(peer.collectFrames())).toInclude('s-late');
  });

  expect(JSON.stringify(peer.collectFrames())).not.toInclude('s-early');
});

test('it ends a peer connection disposed while its handshake is pending', async () => {
  const peer = buildStubPeerSocket();
  const held = Promise.withResolvers<string>();
  const load = mock(() => held.promise);

  const conn = createDaemonConnection(
    peer.socket,
    buildStubDaemonContext({ loadLastUsedAgent: load }),
  );

  const hello = { client: 'atc/test', protocol: PROTOCOL_V, major: CONTRACT_MAJOR };

  conn.applyChunk(buildPeerRequestLine('1', '/daemon/hello', hello));

  await waitFor(() => {
    expect(load).toHaveBeenCalledOnce();
  });

  conn.dispose();

  expect(peer.hasEnded()).toBeTrue();
});

test.each([
  [
    'a handshake',
    '/daemon/hello',
    { client: 'atc/test', protocol: PROTOCOL_V, major: CONTRACT_MAJOR },
    { code: 'unauthorized', message: 'a connection takes one handshake' },
  ],
  ['a request', '/daemon/ping', {}, {}],
  ['a path that names no procedure', '/daemon/ping/', {}, { code: 'unknown_method' }],
])('it answers %s on an open peer connection and keeps it', async (_label, path, body, answer) => {
  const peer = buildStubPeerSocket();
  const conn = createDaemonConnection(peer.socket, buildStubDaemonContext());
  const hello = { client: 'atc/test', protocol: PROTOCOL_V, major: CONTRACT_MAJOR };

  conn.applyChunk(buildPeerRequestLine('1', '/daemon/hello', hello));

  await waitFor(() => {
    expect(peer.collectFrames().map((frame) => frame.id)).toContain('1');
  });

  conn.applyChunk(buildPeerRequestLine('9', path, body));

  const expected: unknown = expect.objectContaining(answer);

  await waitFor(() => {
    expect<unknown[]>(peer.collectFrames()).toContainEqual(
      expect.objectContaining({ id: '9', body: expected }),
    );
  });

  expect(peer.hasEnded()).toBeFalse();
});

test('it ends an open peer connection once disposed, and answers nothing after', async () => {
  const peer = buildStubPeerSocket();
  const conn = createDaemonConnection(peer.socket, buildStubDaemonContext());
  const hello = { client: 'atc/test', protocol: PROTOCOL_V, major: CONTRACT_MAJOR };

  conn.applyChunk(buildPeerRequestLine('1', '/daemon/hello', hello));

  await waitFor(() => {
    expect(peer.collectFrames().map((frame) => frame.id)).toContain('1');
  });

  conn.dispose();
  conn.applyChunk(buildPeerRequestLine('9', '/daemon/ping', {}));

  expect(peer.hasEnded()).toBeTrue();
  expect(peer.collectFrames().map((frame) => frame.id)).toStrictEqual(['1']);
});

test('it writes a refused handshake whole before it ends the connection', async () => {
  const peer = buildStubPeerSocket();
  const conn = createDaemonConnection(peer.socket, buildStubDaemonContext());
  const hello = { client: 'atc/old', protocol: 14 };

  peer.setAccepting(false);
  conn.applyChunk(buildPeerRequestLine('1', '/daemon/hello', hello));

  await waitFor(() => {
    expect(peer.countRefusedWrites()).toBeGreaterThan(0);
  });

  const endedWhileQueued = peer.hasEnded();

  peer.setAccepting(true);
  conn.drain();

  const refusal: unknown = expect.objectContaining({ code: 'protocol_mismatch' });

  await waitFor(() => {
    expect(peer.hasEnded()).toBeTrue();
  });

  expect(endedWhileQueued).toBeFalse();

  expect<unknown[]>(peer.collectFrames()).toStrictEqual([
    expect.objectContaining({ id: '1', body: refusal }),
  ]);
});

test.each([
  [
    'a handshake',
    '/daemon/hello',
    { client: 'atc/test', protocol: PROTOCOL_V, major: CONTRACT_MAJOR },
    { code: 'unauthorized', message: 'a connection takes one handshake' },
  ],
  ['a request', '/daemon/ping', {}, { code: 'unauthorized', message: 'the handshake was refused' }],
  ['a path that names no procedure', '/daemon/ping/', {}, { code: 'unknown_method' }],
])(
  'it answers %s sent behind a refused handshake, then ends the connection once both are written',
  async (_label, path, body, answer) => {
    const peer = buildStubPeerSocket();
    const conn = createDaemonConnection(peer.socket, buildStubDaemonContext());
    const hello = { client: 'atc/old', protocol: 14 };

    peer.setAccepting(false);

    conn.applyChunk(
      buildPeerRequestLine('1', '/daemon/hello', hello) + buildPeerRequestLine('9', path, body),
    );

    await waitFor(() => {
      expect(peer.countRefusedWrites()).toBeGreaterThan(0);
    });

    const endedWhileQueued = peer.hasEnded();

    peer.setAccepting(true);
    conn.drain();

    const expected: unknown = expect.objectContaining(answer);

    await waitFor(() => {
      expect<unknown[]>(peer.collectFrames()).toContainEqual(
        expect.objectContaining({ id: '9', body: expected }),
      );
    });

    await waitFor(() => {
      expect(peer.hasEnded()).toBeTrue();
    });

    expect(endedWhileQueued).toBeFalse();
  },
);

test('it ends a peer connection whose peer wrote its last line once every answer is written', async () => {
  const peer = buildStubPeerSocket();
  const conn = createDaemonConnection(peer.socket, buildStubDaemonContext());

  peer.setAccepting(false);

  conn.applyChunk(
    buildPeerRequestLine('1', '/daemon/hello', {
      client: 'atc/test',
      protocol: PROTOCOL_V,
      major: CONTRACT_MAJOR,
    }) + buildPeerRequestLine('2', '/daemon/ping', {}),
  );

  conn.endInput();

  await waitFor(() => {
    expect(peer.countRefusedWrites()).toBeGreaterThan(0);
  });

  const endedWhileQueued = peer.hasEnded();

  peer.setAccepting(true);
  conn.drain();

  await waitFor(() => {
    expect(peer.hasEnded()).toBeTrue();
  });

  expect(endedWhileQueued).toBeFalse();
  expect<unknown[]>(peer.collectFrames()).toIncludeAllPartialMembers([{ id: '1' }, { id: '2' }]);
});

test('it keeps a peer connection open while its peer has not written its last line', async () => {
  const peer = buildStubPeerSocket();
  const conn = createDaemonConnection(peer.socket, buildStubDaemonContext());

  conn.applyChunk(
    buildPeerRequestLine('1', '/daemon/hello', {
      client: 'atc/test',
      protocol: PROTOCOL_V,
      major: CONTRACT_MAJOR,
    }) + buildPeerRequestLine('2', '/daemon/ping', {}),
  );

  await waitFor(() => {
    expect<unknown[]>(peer.collectFrames()).toPartiallyContain({ id: '2' });
  });

  expect(peer.hasEnded()).toBeFalse();
});

test('it writes no event to a peer connection whose refusal is still queued', async () => {
  const peer = buildStubPeerSocket();
  const conn = createDaemonConnection(peer.socket, buildStubDaemonContext());
  const hello = { client: 'atc/old', protocol: 14 };

  peer.setAccepting(false);
  conn.applyChunk(buildPeerRequestLine('1', '/daemon/hello', hello));

  await waitFor(() => {
    expect(peer.countRefusedWrites()).toBeGreaterThan(0);
  });

  conn.sendEvent({ version: PROTOCOL_V, ev: 'SessionRemoved', sessionID: 's-refused' });
  peer.setAccepting(true);
  conn.drain();

  await waitFor(() => {
    expect(peer.hasEnded()).toBeTrue();
  });

  expect(JSON.stringify(peer.collectFrames())).not.toInclude('s-refused');
});

test('it ends a peer connection disposed while its refusal is still queued', async () => {
  const peer = buildStubPeerSocket();
  const conn = createDaemonConnection(peer.socket, buildStubDaemonContext());
  const hello = { client: 'atc/old', protocol: 14 };

  peer.setAccepting(false);
  conn.applyChunk(buildPeerRequestLine('1', '/daemon/hello', hello));

  await waitFor(() => {
    expect(peer.countRefusedWrites()).toBeGreaterThan(0);
  });

  conn.dispose();

  expect(peer.hasEnded()).toBeTrue();
});

test.each([
  [
    'a handshake',
    '/daemon/hello',
    { client: 'atc/test', protocol: PROTOCOL_V, major: CONTRACT_MAJOR },
    { code: 'unauthorized', message: 'a connection takes one handshake' },
  ],
  ['a request', '/daemon/ping', {}, { code: 'unauthorized', message: 'the connection is closing' }],
  ['a path that names no procedure', '/daemon/ping/', {}, { code: 'unknown_method' }],
])('it answers %s on a peer connection that is closing', async (_label, path, body, answer) => {
  const peer = buildStubPeerSocket();
  const conn = createDaemonConnection(peer.socket, buildStubDaemonContext());
  const hello = { client: 'atc/old', protocol: 14 };

  conn.applyChunk(buildPeerRequestLine('1', '/daemon/hello', hello));

  await waitFor(() => {
    expect(peer.hasEnded()).toBeTrue();
  });

  conn.applyChunk(buildPeerRequestLine('9', path, body));

  const expected: unknown = expect.objectContaining(answer);

  await waitFor(() => {
    expect<unknown[]>(peer.collectFrames()).toContainEqual(
      expect.objectContaining({ id: '9', body: expected }),
    );
  });
});

test('it writes no event to a peer connection that is closing', async () => {
  const peer = buildStubPeerSocket();
  const conn = createDaemonConnection(peer.socket, buildStubDaemonContext());
  const hello = { client: 'atc/old', protocol: 14 };

  conn.applyChunk(buildPeerRequestLine('1', '/daemon/hello', hello));

  await waitFor(() => {
    expect(peer.hasEnded()).toBeTrue();
  });

  conn.sendEvent({ version: PROTOCOL_V, ev: 'SessionRemoved', sessionID: 's-closing' });

  expect(JSON.stringify(peer.collectFrames())).not.toInclude('s-closing');
});

test('it answers nothing on a closing peer connection once disposed', async () => {
  const peer = buildStubPeerSocket();
  const conn = createDaemonConnection(peer.socket, buildStubDaemonContext());
  const hello = { client: 'atc/old', protocol: 14 };

  conn.applyChunk(buildPeerRequestLine('1', '/daemon/hello', hello));

  await waitFor(() => {
    expect(peer.hasEnded()).toBeTrue();
  });

  conn.dispose();
  conn.applyChunk(buildPeerRequestLine('9', '/daemon/ping', {}));

  expect(peer.collectFrames().map((frame) => frame.id)).toStrictEqual(['1']);
});

test.each([
  [
    'a handshake',
    '/daemon/hello',
    { client: 'atc/test', protocol: PROTOCOL_V, major: CONTRACT_MAJOR },
  ],
  ['a request', '/daemon/ping', {}],
  ['a path that names no procedure', '/daemon/ping/', {}],
])('it answers nothing to %s on a closed peer connection', async (_label, path, body) => {
  const peer = buildStubPeerSocket();
  const conn = createDaemonConnection(peer.socket, buildStubDaemonContext());
  const hello = { client: 'atc/test', protocol: PROTOCOL_V, major: CONTRACT_MAJOR };

  conn.applyChunk(buildPeerRequestLine('1', '/daemon/hello', hello));

  await waitFor(() => {
    expect(peer.collectFrames().map((frame) => frame.id)).toContain('1');
  });

  conn.dispose();
  conn.applyChunk(buildPeerRequestLine('9', path, body));

  expect(peer.collectFrames().map((frame) => frame.id)).toStrictEqual(['1']);
});

test('it writes no event to a closed peer connection', async () => {
  const peer = buildStubPeerSocket();
  const conn = createDaemonConnection(peer.socket, buildStubDaemonContext());
  const hello = { client: 'atc/test', protocol: PROTOCOL_V, major: CONTRACT_MAJOR };

  conn.applyChunk(
    buildPeerRequestLine('1', '/daemon/hello', hello) +
      buildPeerRequestLine('2', '/events/subscribe', {}),
  );

  await waitFor(() => {
    expect(peer.collectFrames().map((frame) => frame.id)).toContain('1');
  });

  conn.dispose();
  conn.sendEvent({ version: PROTOCOL_V, ev: 'SessionRemoved', sessionID: 's-closed' });

  expect(JSON.stringify(peer.collectFrames())).not.toInclude('s-closed');
});

test('it takes a second dispose of a closed peer connection as a no-op', () => {
  const peer = buildStubPeerSocket();
  const conn = createDaemonConnection(peer.socket, buildStubDaemonContext());

  conn.dispose();

  expect(() => {
    conn.dispose();
  }).not.toThrow();
});

// xstate warns of an event sent to a stopped actor only in its development
// build, which a run under the development condition loads.
test('it sends a closed peer connection disposed again no event, so xstate warns of none', async () => {
  const script = [
    `import { createDaemonConnection } from '${join(import.meta.dir, 'create-daemon-connection.ts')}';`,
    `import { buildStubDaemonContext } from '${join(import.meta.dir, '..', 'test-utils', 'build-stub-daemon-context.ts')}';`,
    'const socket = { write: (data) => data.length, end: () => {} };',
    'const conn = createDaemonConnection(socket, buildStubDaemonContext());',
    'conn.dispose();',
    'conn.dispose();',
  ].join('\n');

  const result = await run([process.execPath, '--conditions', 'development', '-e', script], {
    cwd: import.meta.dir,
  });

  expect({ exitCode: result.exitCode, stderr: result.stderr }).toStrictEqual({
    exitCode: 0,
    stderr: '',
  });
});

test('it refuses a peer handshake that gives another session than the one the kernel names, and ends the connection', async () => {
  const peer = buildStubPeerSocket();

  const conn = createDaemonConnection(peer.socket, buildStubDaemonContext(), null, {
    id: toSessionID('s-1'),
  });

  const hello = { client: 'atc/test', protocol: PROTOCOL_V, major: CONTRACT_MAJOR, session: 's-2' };

  conn.applyChunk(buildPeerRequestLine('1', '/daemon/hello', hello));

  const refusal: unknown = expect.objectContaining({
    code: 'unauthorized',
    message:
      "daemon.hello gives session 's-2', but the connecting process runs inside session 's-1'",
  });

  await waitFor(() => {
    expect(peer.hasEnded()).toBeTrue();
  });

  expect<unknown[]>(peer.collectFrames()).toStrictEqual([
    expect.objectContaining({ id: '1', body: refusal }),
  ]);
});

test('it acts as the session the kernel names for a peer handshake that gives none', async () => {
  const peer = buildStubPeerSocket();
  const isCallerTree = mock<DaemonContext['isCallerTree']>(() => true);

  const conn = createDaemonConnection(peer.socket, buildStubDaemonContext({ isCallerTree }), null, {
    id: toSessionID('s-1'),
  });

  const hello = { client: 'atc/test', protocol: PROTOCOL_V, major: CONTRACT_MAJOR };
  const add = { session: 's-6', scope: { worktrees: [{ path: '/srv/site' }] } };

  conn.applyChunk(
    buildPeerRequestLine('1', '/daemon/hello', hello) +
      buildPeerRequestLine('2', '/session/scope/add', add),
  );

  await waitFor(() => {
    expect(peer.collectFrames().map((frame) => frame.id)).toContain('2');
  });

  expect(isCallerTree).toHaveBeenCalledExactlyOnceWith(toSessionID('s-6'), toSessionID('s-1'));
});

test('it answers a peer handshake with the session the kernel names as its peer session', async () => {
  const peer = buildStubPeerSocket();

  const conn = createDaemonConnection(peer.socket, buildStubDaemonContext(), null, {
    id: toSessionID('s-1'),
  });

  conn.applyChunk(
    buildPeerRequestLine('1', '/daemon/hello', {
      client: 'atc/test',
      protocol: PROTOCOL_V,
      major: CONTRACT_MAJOR,
    }),
  );

  await waitFor(() => {
    expect(peer.collectFrames()).toHaveLength(1);
  });

  expect<unknown[]>(peer.collectFrames()).toStrictEqual([
    expect.objectContaining({
      id: '1',
      body: {
        daemon: 'atc/test',
        daemonID: 'd-1',
        major: CONTRACT_MAJOR,
        limits: { maxLine: MAX_LINE, maxChunk: 65_536 },
        idempotency: { completedRetentionMs: 86_400_000 },
        lastUsedAgent: 'claude',
        peerSession: 's-1',
        features: [
          'events.read.from-start',
          'daemon.hello.viewer',
          'session.forget.workspace',
          'session.host',
          'full-replay',
          'session.headless',
        ],
      },
    }),
  ]);
});

test('it answers a peer handshake that gives a session, from outside every session, with no peer session', async () => {
  const peer = buildStubPeerSocket();
  const conn = createDaemonConnection(peer.socket, buildStubDaemonContext());
  const hello = { client: 'atc/test', protocol: PROTOCOL_V, major: CONTRACT_MAJOR, session: 's-9' };

  conn.applyChunk(buildPeerRequestLine('1', '/daemon/hello', hello));

  await waitFor(() => {
    expect(peer.collectFrames()).toHaveLength(1);
  });

  expect<unknown[]>(peer.collectFrames()).toStrictEqual([
    expect.objectContaining({ id: '1', body: expect.objectContaining({ peerSession: null }) }),
  ]);
});

test('it answers session.get whose session leaves the view during the read as for a session that does not exist', async () => {
  const entered = Promise.withResolvers<void>();
  const record = Promise.withResolvers<Awaited<ReturnType<DaemonContext['readSessionRecord']>>>();
  const canSeeSession = mock<DaemonContext['canSeeSession']>(() => true);

  const readSessionRecord = mock<DaemonContext['readSessionRecord']>(() => {
    entered.resolve();

    return record.promise;
  });

  readSessionRecord.mockImplementationOnce(() => Promise.resolve('missing'));

  const peer = buildStubPeerSocket();

  const conn = createDaemonConnection(
    peer.socket,
    buildStubDaemonContext({ canSeeSession, readSessionRecord }),
  );

  conn.applyChunk(
    buildPeerRequestLine('1', '/daemon/hello', {
      client: 'atc/test',
      protocol: PROTOCOL_V,
      major: CONTRACT_MAJOR,
      principal: 'narrow',
    }),
  );

  conn.applyChunk(buildPeerRequestLine('2', '/session/get', { session: 's-held' }));

  const missing = await peer.waitForAnswer('2');

  conn.applyChunk(buildPeerRequestLine('3', '/session/get', { session: 's-held' }));

  const held = peer.waitForAnswer('3');

  await entered.promise;

  canSeeSession.mockReturnValue(false);

  record.resolve({
    session: buildMockSessionDescriptor({ id: toSessionID('s-held') }),
    prompt: 'secret',
    lastActivityAt: 0,
    pending: null,
    result: null,
    sessionRecord: null,
    turn: null,
  });

  const answered = await held;

  expect(answered).toStrictEqual(missing);
  expect(answered).toMatchObject({ body: { code: 'no_such_session' } });
});

test('it answers session.screen whose session leaves the view during the read as for a session that does not exist', async () => {
  const entered = Promise.withResolvers<void>();
  const screen = Promise.withResolvers<Awaited<ReturnType<DaemonContext['readSessionScreen']>>>();
  const canSeeSession = mock<DaemonContext['canSeeSession']>(() => true);

  const readSessionScreen = mock<DaemonContext['readSessionScreen']>(() => {
    entered.resolve();

    return screen.promise;
  });

  readSessionScreen.mockImplementationOnce(() => Promise.resolve('missing'));

  const peer = buildStubPeerSocket();

  const conn = createDaemonConnection(
    peer.socket,
    buildStubDaemonContext({ canSeeSession, readSessionScreen }),
  );

  conn.applyChunk(
    buildPeerRequestLine('1', '/daemon/hello', {
      client: 'atc/test',
      protocol: PROTOCOL_V,
      major: CONTRACT_MAJOR,
      principal: 'narrow',
    }),
  );

  conn.applyChunk(buildPeerRequestLine('2', '/session/screen', { session: 's-held' }));

  const missing = await peer.waitForAnswer('2');

  conn.applyChunk(buildPeerRequestLine('3', '/session/screen', { session: 's-held' }));

  const held = peer.waitForAnswer('3');

  await entered.promise;

  canSeeSession.mockReturnValue(false);
  screen.resolve({ text: 'secret', cols: 80, rows: 24 });

  const answered = await held;

  expect(answered).toStrictEqual(missing);
  expect(answered).toMatchObject({ body: { code: 'no_such_session' } });
});

test('it answers session.menu whose session leaves the view during the read as for a session that does not exist', async () => {
  const entered = Promise.withResolvers<void>();
  const menu = Promise.withResolvers<Awaited<ReturnType<DaemonContext['readSessionMenu']>>>();
  const canSeeSession = mock<DaemonContext['canSeeSession']>(() => true);

  const readSessionMenu = mock<DaemonContext['readSessionMenu']>(() => {
    entered.resolve();

    return menu.promise;
  });

  readSessionMenu.mockImplementationOnce(() => Promise.resolve('missing'));

  const peer = buildStubPeerSocket();

  const conn = createDaemonConnection(
    peer.socket,
    buildStubDaemonContext({ canSeeSession, readSessionMenu }),
  );

  conn.applyChunk(
    buildPeerRequestLine('1', '/daemon/hello', {
      client: 'atc/test',
      protocol: PROTOCOL_V,
      major: CONTRACT_MAJOR,
      principal: 'narrow',
    }),
  );

  conn.applyChunk(buildPeerRequestLine('2', '/session/menu', { session: 's-held' }));

  const missing = await peer.waitForAnswer('2');

  conn.applyChunk(buildPeerRequestLine('3', '/session/menu', { session: 's-held' }));

  const held = peer.waitForAnswer('3');

  await entered.promise;

  canSeeSession.mockReturnValue(false);

  menu.resolve({
    text: 'Pick a colour',
    options: [
      { option: 1, label: 'Amber', checked: null, highlighted: true },
      { option: 2, label: 'Teal', checked: null, highlighted: false },
    ],
    menuToken: 'colour-menu',
  });

  const answered = await held;

  expect(answered).toStrictEqual(missing);
  expect(answered).toMatchObject({ body: { code: 'no_such_session' } });
});

test('it answers session.read whose session leaves the view during the read as for a session that does not exist', async () => {
  const entered = Promise.withResolvers<void>();

  const transcript =
    Promise.withResolvers<Awaited<ReturnType<DaemonContext['loadSessionTranscript']>>>();

  const canSeeSession = mock<DaemonContext['canSeeSession']>(() => true);

  const loadSessionTranscript = mock<DaemonContext['loadSessionTranscript']>(() => {
    entered.resolve();

    return transcript.promise;
  });

  loadSessionTranscript.mockImplementationOnce(() => Promise.resolve('missing'));

  const peer = buildStubPeerSocket();

  const conn = createDaemonConnection(
    peer.socket,
    buildStubDaemonContext({ canSeeSession, loadSessionTranscript }),
  );

  conn.applyChunk(
    buildPeerRequestLine('1', '/daemon/hello', {
      client: 'atc/test',
      protocol: PROTOCOL_V,
      major: CONTRACT_MAJOR,
      principal: 'narrow',
    }),
  );

  conn.applyChunk(buildPeerRequestLine('2', '/session/read', { session: 's-held' }));

  const missing = await peer.waitForAnswer('2');

  conn.applyChunk(buildPeerRequestLine('3', '/session/read', { session: 's-held' }));

  const held = peer.waitForAnswer('3');

  await entered.promise;

  canSeeSession.mockReturnValue(false);

  transcript.resolve({
    path: '/srv/secret/transcript.jsonl',
    page: { rows: [], offset: 0, more: false },
  });

  const answered = await held;

  expect(answered).toStrictEqual(missing);
  expect(answered).toMatchObject({ body: { code: 'no_such_session' } });
});

test('it leaves out of events.read the events of a session that leaves the view during the read', async () => {
  const entered = Promise.withResolvers<void>();
  const events = Promise.withResolvers<Awaited<ReturnType<DaemonContext['readEvents']>>>();
  const canSeeSession = mock<DaemonContext['canSeeSession']>(() => true);

  const readEvents = mock<DaemonContext['readEvents']>(() => {
    entered.resolve();

    return events.promise;
  });

  readEvents.mockImplementationOnce(() => Promise.resolve({ events: [], more: false }));

  const peer = buildStubPeerSocket();

  const conn = createDaemonConnection(
    peer.socket,
    buildStubDaemonContext({ canSeeSession, readEvents }),
  );

  conn.applyChunk(
    buildPeerRequestLine('1', '/daemon/hello', {
      client: 'atc/test',
      protocol: PROTOCOL_V,
      major: CONTRACT_MAJOR,
      principal: 'narrow',
    }),
  );

  conn.applyChunk(buildPeerRequestLine('2', '/events/read', { session: 's-held', waitMs: 0 }));

  const empty = await peer.waitForAnswer('2');

  conn.applyChunk(buildPeerRequestLine('3', '/events/read', { session: 's-held', waitMs: 0 }));

  const held = peer.waitForAnswer('3');

  await entered.promise;

  canSeeSession.mockReturnValue(false);

  events.resolve({
    events: [
      {
        cursor: 'c-1',
        at: 0,
        session: 's-held',
        name: 'secret',
        kind: 'message-queued',
        detail: 'secret',
      },
    ],
    more: false,
  });

  const answered = await held;

  expect(answered).toStrictEqual(empty);
  expect(answered).toMatchObject({ body: { events: [], more: false } });
});

test('it answers note.get whose session leaves the view during the read as for a note that does not exist', async () => {
  const entered = Promise.withResolvers<void>();
  const note = Promise.withResolvers<Awaited<ReturnType<DaemonContext['readNote']>>>();
  const canSeeSession = mock<DaemonContext['canSeeSession']>(() => true);

  const readNote = mock<DaemonContext['readNote']>(() => {
    entered.resolve();

    return note.promise;
  });

  readNote.mockImplementationOnce(() => Promise.resolve(null));

  const peer = buildStubPeerSocket();

  const conn = createDaemonConnection(
    peer.socket,
    buildStubDaemonContext({ canSeeSession, readNote }),
  );

  conn.applyChunk(
    buildPeerRequestLine('1', '/daemon/hello', {
      client: 'atc/test',
      protocol: PROTOCOL_V,
      major: CONTRACT_MAJOR,
      principal: 'narrow',
    }),
  );

  conn.applyChunk(buildPeerRequestLine('2', '/note/get', { note: 'WyJldmVudHMiLDFd' }));

  const missing = await peer.waitForAnswer('2');

  conn.applyChunk(buildPeerRequestLine('3', '/note/get', { note: 'WyJldmVudHMiLDFd' }));

  const held = peer.waitForAnswer('3');

  await entered.promise;

  canSeeSession.mockReturnValue(false);

  note.resolve({
    owner: toSessionID('s-held'),
    view: {
      note: 'WyJldmVudHMiLDFd',
      at: 0,
      session: 's-held',
      name: 'secret',
      label: 'l',
      text: 'secret',
      complete: true,
    },
  });

  const answered = await held;

  expect(answered).toStrictEqual(missing);
  expect(answered).toMatchObject({ body: { code: 'bad_args' } });
});

test('it answers note.get whose sender leaves the view during the read as for a note that does not exist, whatever session its view is named by', async () => {
  const entered = Promise.withResolvers<void>();
  const note = Promise.withResolvers<Awaited<ReturnType<DaemonContext['readNote']>>>();
  const canSeeSession = mock<DaemonContext['canSeeSession']>(() => true);

  const readNote = mock<DaemonContext['readNote']>(() => {
    entered.resolve();

    return note.promise;
  });

  readNote.mockImplementationOnce(() => Promise.resolve(null));

  const peer = buildStubPeerSocket();

  const conn = createDaemonConnection(
    peer.socket,
    buildStubDaemonContext({ canSeeSession, readNote }),
  );

  conn.applyChunk(
    buildPeerRequestLine('1', '/daemon/hello', {
      client: 'atc/test',
      protocol: PROTOCOL_V,
      major: CONTRACT_MAJOR,
      principal: 'narrow',
    }),
  );

  conn.applyChunk(buildPeerRequestLine('2', '/note/get', { note: 'WyJldmVudHMiLDFd' }));

  const missing = await peer.waitForAnswer('2');

  conn.applyChunk(buildPeerRequestLine('3', '/note/get', { note: 'WyJldmVudHMiLDFd' }));

  const held = peer.waitForAnswer('3');

  await entered.promise;

  canSeeSession.mockImplementation((id) => id !== 's-held');

  note.resolve({
    owner: toSessionID('s-held'),
    view: {
      note: 'WyJldmVudHMiLDFd',
      at: 0,
      session: 's-shown',
      name: 'shown',
      label: 'l',
      text: 'secret',
      complete: true,
    },
  });

  const answered = await held;

  expect(answered).toStrictEqual(missing);
  expect(answered).toMatchObject({ body: { code: 'bad_args' } });
});

test('it answers message.get whose session leaves the view during the wait as for an unknown message', async () => {
  const entered = Promise.withResolvers<void>();
  const message = Promise.withResolvers<Awaited<ReturnType<DaemonContext['readMessage']>>>();
  const canSeeSession = mock<DaemonContext['canSeeSession']>(() => true);

  const readMessage = mock<DaemonContext['readMessage']>(() => {
    entered.resolve();

    return message.promise;
  });

  readMessage.mockImplementationOnce(() => Promise.resolve(null));

  const peer = buildStubPeerSocket();

  const conn = createDaemonConnection(
    peer.socket,
    buildStubDaemonContext({ canSeeSession, readMessage }),
  );

  conn.applyChunk(
    buildPeerRequestLine('1', '/daemon/hello', {
      client: 'atc/test',
      protocol: PROTOCOL_V,
      major: CONTRACT_MAJOR,
      principal: 'narrow',
    }),
  );

  conn.applyChunk(buildPeerRequestLine('2', '/message/get', { message: 'm-held', waitMs: 0 }));

  const unknown = await peer.waitForAnswer('2');

  conn.applyChunk(buildPeerRequestLine('3', '/message/get', { message: 'm-held', waitMs: 30_000 }));

  const held = peer.waitForAnswer('3');

  await entered.promise;

  canSeeSession.mockReturnValue(false);

  message.resolve({
    session: toSessionID('s-held'),
    record: buildMockMessageRecord({
      id: toMessageID('m-held'),
      atcID: toSessionID('s-held'),
      status: 'delivered',
    }),
    answeredWith: [],
  });

  const answered = await held;

  expect(answered).toStrictEqual(unknown);
  expect(answered).toMatchObject({ body: { code: 'bad_args' } });
});

test('it answers message.ack whose session leaves the view during the ack as for an unknown message', async () => {
  const entered = Promise.withResolvers<void>();
  const ack = Promise.withResolvers<Awaited<ReturnType<DaemonContext['ackMessage']>>>();
  const canSeeSession = mock<DaemonContext['canSeeSession']>(() => true);

  const ackMessage = mock<DaemonContext['ackMessage']>(() => {
    entered.resolve();

    return ack.promise;
  });

  ackMessage.mockImplementationOnce(() => Promise.resolve('unknown'));

  const peer = buildStubPeerSocket();

  const conn = createDaemonConnection(
    peer.socket,
    buildStubDaemonContext({ canSeeSession, ackMessage }),
  );

  conn.applyChunk(
    buildPeerRequestLine('1', '/daemon/hello', {
      client: 'atc/test',
      protocol: PROTOCOL_V,
      major: CONTRACT_MAJOR,
      principal: 'narrow',
    }),
  );

  conn.applyChunk(
    buildPeerRequestLine('2', '/message/ack', { session: 's-held', message: 'm-held' }),
  );

  const unknown = await peer.waitForAnswer('2');

  conn.applyChunk(
    buildPeerRequestLine('3', '/message/ack', { session: 's-held', message: 'm-held' }),
  );

  const held = peer.waitForAnswer('3');

  await entered.promise;

  canSeeSession.mockReturnValue(false);

  ack.resolve(
    buildMockMessageRecord({
      id: toMessageID('m-held'),
      atcID: toSessionID('s-held'),
      status: 'delivered',
    }),
  );

  const answered = await held;

  expect(answered).toStrictEqual(unknown);
  expect(answered).toMatchObject({ body: { code: 'bad_args' } });
});

test('it answers session.message whose session leaves the view during the write as for a session that does not exist', async () => {
  const entered = Promise.withResolvers<void>();
  const write = Promise.withResolvers<Awaited<ReturnType<DaemonContext['writeSessionMessage']>>>();
  const canSeeSession = mock<DaemonContext['canSeeSession']>(() => true);

  const writeSessionMessage = mock<DaemonContext['writeSessionMessage']>(() => {
    entered.resolve();

    return write.promise;
  });

  writeSessionMessage.mockImplementationOnce(() => Promise.resolve('missing'));

  const peer = buildStubPeerSocket();

  const conn = createDaemonConnection(
    peer.socket,
    buildStubDaemonContext({ canSeeSession, writeSessionMessage }),
  );

  conn.applyChunk(
    buildPeerRequestLine('1', '/daemon/hello', {
      client: 'atc/test',
      protocol: PROTOCOL_V,
      major: CONTRACT_MAJOR,
      principal: 'narrow',
    }),
  );

  conn.applyChunk(
    buildPeerRequestLine('2', '/session/message', { session: 's-held', text: 'hello' }),
  );

  const missing = await peer.waitForAnswer('2');

  conn.applyChunk(
    buildPeerRequestLine('3', '/session/message', {
      session: 's-held',
      from: 'remote',
      text: 'hello',
    }),
  );

  const held = peer.waitForAnswer('3');

  await entered.promise;

  canSeeSession.mockReturnValue(false);
  write.resolve({ message: 'm-1', status: 'queued' });

  const answered = await held;

  expect(answered).toStrictEqual(missing);
  expect(answered).toMatchObject({ body: { code: 'no_such_session' } });
});

test('it refuses a spawn whose session leaves the view before the answer as a replay out of reach is refused', async () => {
  const entered = Promise.withResolvers<void>();
  const spawn = Promise.withResolvers<Awaited<ReturnType<DaemonContext['spawnSession']>>>();
  const canSeeSession = mock<DaemonContext['canSeeSession']>(() => true);
  const peer = buildStubPeerSocket();

  const conn = createDaemonConnection(
    peer.socket,
    buildStubDaemonContext({
      canSeeSession,
      spawnSession: () => {
        entered.resolve();

        return spawn.promise;
      },
    }),
  );

  conn.applyChunk(
    buildPeerRequestLine('1', '/daemon/hello', {
      client: 'atc/test',
      protocol: PROTOCOL_V,
      major: CONTRACT_MAJOR,
      principal: 'narrow',
    }),
  );

  conn.applyChunk(buildPeerRequestLine('2', '/session/spawn', { cwd: '/srv/project' }));

  const held = peer.waitForAnswer('2');

  await entered.promise;

  canSeeSession.mockReturnValue(false);

  spawn.resolve({
    session: buildMockSessionDescriptor({
      id: toSessionID('s-new'),
      name: 'secret',
      locator: { daemonID: toDaemonID('d-1'), targetID: 'local' },
    }),
  });

  const answered = await held;

  expect(answered).toStrictEqual({
    status: 500,
    headers: {},
    body: {
      defined: true,
      code: 'target_forbidden',
      message:
        "this client may not use execution target 'local'. Grant it to the client under principals in config.json and restart the daemon",
      data: { target: 'local' },
    },
  });
});

test('it leaves out of fleet.list a session that leaves the view during the read', async () => {
  const entered = Promise.withResolvers<void>();
  const fleet = Promise.withResolvers<Awaited<ReturnType<DaemonContext['readFleet']>>>();
  const canSeeSession = mock<DaemonContext['canSeeSession']>(() => true);

  const readFleet = mock<DaemonContext['readFleet']>(() => {
    entered.resolve();

    return fleet.promise;
  });

  readFleet.mockImplementationOnce(() => Promise.resolve([]));

  const peer = buildStubPeerSocket();

  const conn = createDaemonConnection(
    peer.socket,
    buildStubDaemonContext({ canSeeSession, readFleet }),
  );

  conn.applyChunk(
    buildPeerRequestLine('1', '/daemon/hello', {
      client: 'atc/test',
      protocol: PROTOCOL_V,
      major: CONTRACT_MAJOR,
      principal: 'narrow',
    }),
  );

  conn.applyChunk(buildPeerRequestLine('2', '/fleet/list', {}));

  const empty = await peer.waitForAnswer('2');

  conn.applyChunk(buildPeerRequestLine('3', '/fleet/list', {}));

  const held = peer.waitForAnswer('3');

  await entered.promise;

  canSeeSession.mockReturnValue(false);
  fleet.resolve([buildMockFleetEntry({ sessionID: toSessionID('s-held') })]);

  const answered = await held;

  expect(answered).toStrictEqual(empty);
  expect(answered).toMatchObject({ body: { fleet: [] } });
});

test('it refuses a peer handshake of a later contract major that sends the current protocol, naming both builds, and ends the connection', async () => {
  const peer = buildStubPeerSocket();
  const conn = createDaemonConnection(peer.socket, buildStubDaemonContext());

  conn.applyChunk(
    buildPeerRequestLine('1', '/daemon/hello', {
      client: 'atc/newer-build',
      protocol: PROTOCOL_V,
      major: CONTRACT_MAJOR + 1,
    }),
  );

  const refused = await peer.waitForAnswer('1');

  expect(refused).toMatchObject({
    body: {
      code: 'protocol_mismatch',
      message: `atc/newer-build speaks contract major ${CONTRACT_MAJOR + 1}, daemon atc/test speaks contract major ${CONTRACT_MAJOR}; update the daemon to an atc release that speaks contract major ${CONTRACT_MAJOR + 1}, such as the client's, and restart it`,
      data: { daemonProtocol: PROTOCOL_V, daemonMajor: CONTRACT_MAJOR },
    },
  });

  await waitFor(() => {
    expect(peer.hasEnded()).toBeTrue();
  });
});

test('it refuses a peer handshake of a later contract major that sends no protocol, naming both builds, and ends the connection', async () => {
  const peer = buildStubPeerSocket();
  const conn = createDaemonConnection(peer.socket, buildStubDaemonContext());

  conn.applyChunk(
    buildPeerRequestLine('1', '/daemon/hello', {
      client: 'atc/newer-build',
      major: CONTRACT_MAJOR + 1,
    }),
  );

  const refused = await peer.waitForAnswer('1');

  expect(refused).toMatchObject({
    body: {
      code: 'protocol_mismatch',
      message: `atc/newer-build speaks contract major ${CONTRACT_MAJOR + 1}, daemon atc/test speaks contract major ${CONTRACT_MAJOR}; update the daemon to an atc release that speaks contract major ${CONTRACT_MAJOR + 1}, such as the client's, and restart it`,
      data: { daemonProtocol: PROTOCOL_V, daemonMajor: CONTRACT_MAJOR },
    },
  });

  await waitFor(() => {
    expect(peer.hasEnded()).toBeTrue();
  });
});
