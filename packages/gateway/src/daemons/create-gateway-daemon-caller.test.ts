import { expect, test } from 'bun:test';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildStubClock } from '@atc/core/test-utils/build-stub-clock';
import { getRecord } from '@atc/core/test-utils/get-record';
import { startTestDaemon } from '@atc/daemon/test-utils/start-test-daemon';
import { buildMockAgentAdapter } from '@atc/plugin-api/test-utils/build-mock-agent-adapter';
import { createDaemonClient } from '@atc/protocol/client';
import { startStubLegacyDaemon } from '@atc/protocol/test-utils/start-stub-legacy-daemon';
import { PROTOCOL_V } from '@atc/protocol/wire';
import { seedSweptIdempotencyKeys } from '@atc/store/test-utils/seed-swept-idempotency-keys';
import { CONTRACT_MAJOR, CONTRACT_VERSION, DAEMON_FEATURES } from '@atcx/contract';
import { registerTestCleanup, waitFor } from '@zgeoff/testing';
import invariant from 'tiny-invariant';
import { buildMockRegistryDaemon } from '../test-utils/build-mock-registry-daemon';
import { buildStubChannelOpener } from '../test-utils/build-stub-channel-opener';
import { startCutProxy } from '../test-utils/start-cut-proxy';
import { startStubUnansweringListener } from '../test-utils/start-stub-unanswering-listener';
import type { RegistryDaemon } from '../types';
import { createGatewayDaemonCaller } from './create-gateway-daemon-caller';

async function setupTest() {
  const daemon = await startTestDaemon({
    prefix: 'atc-daemon-caller-',
    options: (paths) => {
      writeFileSync(join(paths.directory, 'token'), `${'a'.repeat(32)}\n`);

      return {
        adapter: buildMockAgentAdapter({ takesMessages: true }),

        principals: new Map([['gw', ['local']]]),
        listen: { host: '127.0.0.1', port: 0, tokenFile: join(paths.directory, 'token') },
      };
    },
  });

  const prober = createDaemonClient(daemon.socketPath);

  registerTestCleanup(() => {
    prober.stop();
  });

  const hello = await prober.sendHello(daemon.build);

  return {
    daemon,
    port: Number(daemon.daemon.listenPort),
    daemonID: String(hello['daemonID']),
  };
}

test('it answers a request through a daemon whose handshake returns the pinned id', async () => {
  const ctx = await setupTest();

  const caller = createGatewayDaemonCaller({
    daemon: buildMockRegistryDaemon({
      name: 'cloud',
      address: { host: '127.0.0.1', port: ctx.port },
      daemonID: ctx.daemonID,
      token: 'a'.repeat(32),
    }),
    build: 'atc-gateway/test',
    onWarning: () => {},
    openChannel: (address) => createDaemonClient({ hostname: address.host, port: address.port }),
  });

  registerTestCleanup(() => caller.stop());

  const listed = await caller.sendRequest('session.list', {}, { id: 'gw', name: 'Lantern Notes' });

  expect(listed).toStrictEqual({ sessions: [] });
});

test('it reads the build and key retention from the handshake', async () => {
  const ctx = await setupTest();

  const caller = createGatewayDaemonCaller({
    daemon: buildMockRegistryDaemon({
      name: 'cloud',
      address: { host: '127.0.0.1', port: ctx.port },
      daemonID: ctx.daemonID,
      token: 'a'.repeat(32),
    }),
    build: 'atc-gateway/test',
    onWarning: () => {},
    openChannel: (address) => createDaemonClient({ hostname: address.host, port: address.port }),
  });

  registerTestCleanup(() => caller.stop());

  const hello = await caller.readHello();

  expect(hello).toStrictEqual({
    build: ctx.daemon.build,
    daemonID: ctx.daemonID,
    retentionMs: 86_400_000,
    features: expect.toBeArray(),
  });
});

test('it refuses a daemon behind another state identity as daemon_changed and sends it nothing', async () => {
  const ctx = await setupTest();

  const caller = createGatewayDaemonCaller({
    daemon: buildMockRegistryDaemon({
      name: 'cloud',
      address: { host: '127.0.0.1', port: ctx.port },
      daemonID: '0f6c2a8e-3d51-4b7a-9c2e-5a8d1e4f7b30',
      token: 'a'.repeat(32),
    }),
    build: 'atc-gateway/test',
    onWarning: () => {},
    openChannel: (address) => createDaemonClient({ hostname: address.host, port: address.port }),
  });

  registerTestCleanup(() => caller.stop());

  const spawned = caller.sendRequest(
    'session.spawn',
    { cwd: ctx.daemon.directory },
    { id: 'gw', name: 'Lantern Notes' },
  );

  await expect(spawned).rejects.toMatchObject({
    code: 'daemon_unavailable',
    data: { daemon: 'cloud', reason: 'daemon_changed' },
  });

  await expect(ctx.daemon.client.sendRequest('session.list')).resolves.toStrictEqual({
    sessions: [],
  });
});

test('it refuses a daemon that rejects the token as daemon_unauthorized', async () => {
  const ctx = await setupTest();

  const caller = createGatewayDaemonCaller({
    daemon: buildMockRegistryDaemon({
      name: 'cloud',
      address: { host: '127.0.0.1', port: ctx.port },
      daemonID: ctx.daemonID,
      token: 'w'.repeat(32),
    }),
    build: 'atc-gateway/test',
    onWarning: () => {},
    openChannel: (address) => createDaemonClient({ hostname: address.host, port: address.port }),
  });

  registerTestCleanup(() => caller.stop());

  await expect(
    caller.sendRequest('session.list', {}, { id: 'gw', name: 'Lantern Notes' }),
  ).rejects.toMatchObject({
    code: 'daemon_unauthorized',
    data: { daemon: 'cloud' },
  });
});

test('it refuses a daemon nothing listens for as daemon_unavailable', async () => {
  const caller = createGatewayDaemonCaller({
    daemon: buildMockRegistryDaemon({
      name: 'cloud',

      address: { host: '127.0.0.1', port: 0 },
    }),
    build: 'atc-gateway/test',
    onWarning: () => {},
    openChannel: (address) => createDaemonClient({ hostname: address.host, port: address.port }),
  });

  registerTestCleanup(() => caller.stop());

  await expect(
    caller.sendRequest('session.list', {}, { id: 'gw', name: 'Lantern Notes' }),
  ).rejects.toMatchObject({
    code: 'daemon_unavailable',
    message: "daemon 'cloud' is unreachable",
    data: { daemon: 'cloud' },
  });
});

test("it passes a daemon's own error through with its code", async () => {
  const ctx = await setupTest();

  const caller = createGatewayDaemonCaller({
    daemon: buildMockRegistryDaemon({
      name: 'cloud',
      address: { host: '127.0.0.1', port: ctx.port },
      daemonID: ctx.daemonID,
      token: 'a'.repeat(32),
    }),
    build: 'atc-gateway/test',
    onWarning: () => {},
    openChannel: (address) => createDaemonClient({ hostname: address.host, port: address.port }),
  });

  registerTestCleanup(() => caller.stop());

  await expect(
    caller.sendRequest('session.get', { session: 'nope' }, { id: 'gw', name: 'Lantern Notes' }),
  ).rejects.toMatchObject({
    code: 'no_such_session',
    message: "no session 'nope'",
  });
});

test('it retries a keyed spawn whose response was lost once on the same daemon, which spawns once', async () => {
  const ctx = await setupTest();

  const proxy = startCutProxy({
    target: { hostname: '127.0.0.1', port: ctx.port },
    method: 'session.spawn',
    cuts: 1,
    mode: 'close',
  });

  const caller = createGatewayDaemonCaller({
    daemon: buildMockRegistryDaemon({
      name: 'cloud',
      address: { host: '127.0.0.1', port: proxy.port },
      daemonID: ctx.daemonID,
      token: 'a'.repeat(32),
    }),
    build: 'atc-gateway/test',
    onWarning: () => {},
    openChannel: (address) => createDaemonClient({ hostname: address.host, port: address.port }),
  });

  registerTestCleanup(() => caller.stop());

  const spawned = await caller.sendRequest(
    'session.spawn',
    { cwd: ctx.daemon.directory, idempotencyKey: 'spawn-1' },
    { id: 'gw', name: 'Lantern Notes' },
  );

  expect(proxy.countRequests()).toBe(2);

  await expect(ctx.daemon.client.sendRequest('session.list')).resolves.toStrictEqual({
    sessions: [expect.objectContaining({ id: getRecord(spawned, 'session')['id'] })],
  });
});

test('it answers outcome_unknown for an unkeyed spawn whose response was lost', async () => {
  const ctx = await setupTest();

  const proxy = startCutProxy({
    target: { hostname: '127.0.0.1', port: ctx.port },
    method: 'session.spawn',
    cuts: 1,
    mode: 'close',
  });

  const caller = createGatewayDaemonCaller({
    daemon: buildMockRegistryDaemon({
      name: 'cloud',
      address: { host: '127.0.0.1', port: proxy.port },
      daemonID: ctx.daemonID,
      token: 'a'.repeat(32),
    }),
    build: 'atc-gateway/test',
    onWarning: () => {},
    openChannel: (address) => createDaemonClient({ hostname: address.host, port: address.port }),
  });

  registerTestCleanup(() => caller.stop());

  const spawned = caller.sendRequest(
    'session.spawn',
    { cwd: ctx.daemon.directory },
    { id: 'gw', name: 'Lantern Notes' },
  );

  await expect(spawned).rejects.toMatchObject({
    code: 'outcome_unknown',
    data: { daemon: 'cloud' },
  });

  expect(proxy.countRequests()).toBe(1);
});

test('it answers outcome_unknown for a keyed spawn whose retry also lost its response', async () => {
  const ctx = await setupTest();

  const proxy = startCutProxy({
    target: { hostname: '127.0.0.1', port: ctx.port },
    method: 'session.spawn',
    cuts: 2,
    mode: 'close',
  });

  const caller = createGatewayDaemonCaller({
    daemon: buildMockRegistryDaemon({
      name: 'cloud',
      address: { host: '127.0.0.1', port: proxy.port },
      daemonID: ctx.daemonID,
      token: 'a'.repeat(32),
    }),
    build: 'atc-gateway/test',
    onWarning: () => {},
    openChannel: (address) => createDaemonClient({ hostname: address.host, port: address.port }),
  });

  registerTestCleanup(() => caller.stop());

  const spawned = caller.sendRequest(
    'session.spawn',
    { cwd: ctx.daemon.directory, idempotencyKey: 'spawn-2' },
    { id: 'gw', name: 'Lantern Notes' },
  );

  await expect(spawned).rejects.toMatchObject({
    code: 'outcome_unknown',
    data: { daemon: 'cloud' },
  });

  expect(proxy.countRequests()).toBe(2);
});

test('it retries a keyed spawn whose response timed out on a fresh connection', async () => {
  const ctx = await setupTest();

  const proxy = startCutProxy({
    target: { hostname: '127.0.0.1', port: ctx.port },
    method: 'session.spawn',
    cuts: 1,
    mode: 'hold',
  });

  const clock = buildStubClock(0);

  const opener = buildStubChannelOpener([
    (address: RegistryDaemon['address']) =>
      createDaemonClient({ hostname: address.host, port: address.port }),
  ]);

  const caller = createGatewayDaemonCaller({
    daemon: buildMockRegistryDaemon({
      name: 'cloud',
      address: { host: '127.0.0.1', port: proxy.port },
      daemonID: ctx.daemonID,
      token: 'a'.repeat(32),
    }),
    build: 'atc-gateway/test',
    onWarning: () => {},
    openChannel: opener.open,
    responseTimeoutMs: 500,
    clock,
  });

  registerTestCleanup(() => caller.stop());

  const spawning = caller.sendRequest(
    'session.spawn',
    { cwd: ctx.daemon.directory, idempotencyKey: 'spawn-3' },
    { id: 'gw', name: 'Lantern Notes' },
  );

  await waitFor(async () => {
    const listed = await ctx.daemon.client.sendRequest('session.list');

    expect(listed['sessions']).toHaveLength(1);
  });

  await waitFor(() => {
    expect(clock.collectPending()).toStrictEqual([500]);
  });

  clock.advance(500);

  const spawned = await spawning;

  await expect(ctx.daemon.client.sendRequest('session.list')).resolves.toStrictEqual({
    sessions: [expect.objectContaining({ id: getRecord(spawned, 'session')['id'] })],
  });

  expect(opener.countOpened()).toBe(2);
});

test('it refuses a daemon that never answers the handshake as daemon_unavailable once the connect time passes', async () => {
  const silent = startStubUnansweringListener();
  const clock = buildStubClock(0);

  const caller = createGatewayDaemonCaller({
    daemon: buildMockRegistryDaemon({
      name: 'cloud',
      address: { host: '127.0.0.1', port: silent.port },
    }),
    build: 'atc-gateway/test',
    onWarning: () => {},
    openChannel: (address) => createDaemonClient({ hostname: address.host, port: address.port }),
    connectTimeoutMs: 300,
    clock,
  });

  registerTestCleanup(() => caller.stop());

  const listed = caller.sendRequest('session.list', {}, { id: 'gw', name: 'Lantern Notes' });

  expect(clock.collectPending()).toStrictEqual([300]);

  clock.advance(300);

  await expect(listed).rejects.toMatchObject({
    code: 'daemon_unavailable',
    message: "daemon 'cloud' did not answer the connection in time",
  });
});

test('it resends a keyed spawn replay-only, so a resend after the daemon swept the key spawns nothing and answers outcome_unknown', async () => {
  const ctx = await setupTest();

  const proxy = startCutProxy({
    target: { hostname: '127.0.0.1', port: ctx.port },
    method: 'session.spawn',
    cuts: 1,
    mode: 'close',
  });

  const opener = buildStubChannelOpener(
    [
      (address: RegistryDaemon['address']) =>
        createDaemonClient({ hostname: address.host, port: address.port }),
    ],
    { holdDial: 2 },
  );

  const caller = createGatewayDaemonCaller({
    daemon: buildMockRegistryDaemon({
      name: 'cloud',
      address: { host: '127.0.0.1', port: proxy.port },
      daemonID: ctx.daemonID,
      token: 'a'.repeat(32),
    }),
    build: 'atc-gateway/test',
    onWarning: () => {},
    openChannel: opener.open,
  });

  registerTestCleanup(() => caller.stop());

  const spawned = caller.sendRequest(
    'session.spawn',
    { cwd: ctx.daemon.directory, idempotencyKey: 'spawn-swept' },
    { id: 'gw', name: 'Lantern Notes' },
  );

  await opener.waitForHeld();

  await seedSweptIdempotencyKeys({ dbPath: ctx.daemon.dbPath });

  opener.releaseHeld();

  await expect(spawned).rejects.toMatchObject({
    code: 'outcome_unknown',
    data: { daemon: 'cloud' },
  });

  expect(proxy.countRequests()).toBe(2);

  await expect(ctx.daemon.client.sendRequest('session.list')).resolves.toStrictEqual({
    sessions: [expect.anything()],
  });
});

test('it holds concurrent first requests until the handshake answers, so the daemon never sees a pipelined line', async () => {
  const ctx = await setupTest();

  const caller = createGatewayDaemonCaller({
    daemon: buildMockRegistryDaemon({
      name: 'cloud',
      address: { host: '127.0.0.1', port: ctx.port },
      daemonID: ctx.daemonID,
      token: 'a'.repeat(32),
    }),
    build: 'atc-gateway/test',
    onWarning: () => {},
    openChannel: (address) => createDaemonClient({ hostname: address.host, port: address.port }),
  });

  registerTestCleanup(() => caller.stop());

  const answers = await Promise.all(
    Array.from({ length: 5 }, () =>
      caller.sendRequest('session.list', {}, { id: 'gw', name: 'Lantern Notes' }),
    ),
  );

  expect(answers).toStrictEqual(Array.from({ length: 5 }, () => ({ sessions: [] })));
});

test('it gives a long poll its own waitMs on top of the response time on the same connection', async () => {
  const ctx = await setupTest();

  const clock = buildStubClock(0);

  const opener = buildStubChannelOpener([
    (address: RegistryDaemon['address']) =>
      createDaemonClient({ hostname: address.host, port: address.port }),
  ]);

  const caller = createGatewayDaemonCaller({
    daemon: buildMockRegistryDaemon({
      name: 'cloud',
      address: { host: '127.0.0.1', port: ctx.port },
      daemonID: ctx.daemonID,
      token: 'a'.repeat(32),
    }),
    build: 'atc-gateway/test',
    onWarning: () => {},
    openChannel: opener.open,
    connectTimeoutMs: 10_000,
    responseTimeoutMs: 500,
    clock,
  });

  registerTestCleanup(() => caller.stop());

  const spawned = await caller.sendRequest(
    'session.spawn',
    { cwd: ctx.daemon.directory },
    { id: 'gw', name: 'Lantern Notes' },
  );

  const caughtUp = await caller.sendRequest('events.read', {}, { id: 'gw', name: 'Lantern Notes' });

  const waiting = caller.sendRequest(
    'events.read',
    { cursor: caughtUp['cursor'], waitMs: 1500 },
    { id: 'gw', name: 'Lantern Notes' },
  );

  await waitFor(() => {
    expect(clock.collectPending()).toStrictEqual([2000]);
  });

  await caller.sendRequest(
    'session.message',
    { session: getRecord(spawned, 'session')['id'], from: 'tester', text: 'wake' },
    { id: 'gw', name: 'Lantern Notes' },
  );

  const waited = await waiting;

  expect(waited['events']).toStrictEqual([
    expect.objectContaining({
      kind: 'message-queued',
      session: getRecord(spawned, 'session')['id'],
    }),
  ]);

  expect(clock.collectDelays()).toStrictEqual([10_000, 500, 500, 2000, 500]);
  expect(opener.countOpened()).toBe(1);
});

test('it sends the name of the principal beside it', async () => {
  const ctx = await setupTest();

  const caller = createGatewayDaemonCaller({
    daemon: buildMockRegistryDaemon({
      name: 'cloud',
      address: { host: '127.0.0.1', port: ctx.port },
      daemonID: ctx.daemonID,
      token: 'a'.repeat(32),
    }),
    build: 'atc-gateway/test',
    onWarning: () => {},
    openChannel: (address) => createDaemonClient({ hostname: address.host, port: address.port }),
  });

  registerTestCleanup(() => caller.stop());

  const spawned = await ctx.daemon.client.sendRequest('session.spawn', {
    cwd: ctx.daemon.directory,
  });

  const sessionID = getRecord(spawned, 'session')['id'];

  const sent = await caller.sendRequest(
    'session.message',
    { session: sessionID, text: 'check the tide tables', from: 'impostor' },
    { id: 'gw', name: 'Lantern Notes' },
  );

  const got = await ctx.daemon.client.sendRequest('message.get', { message: sent['message'] });

  expect(got).toMatchObject({
    from: 'Lantern Notes',
    sender: { kind: 'connector', client: 'gw', name: 'Lantern Notes' },
  });
});

test('it serves a daemon on the contract version without a warning', async () => {
  const daemon = await startTestDaemon({
    prefix: 'atc-daemon-caller-',
    build: `atc/${CONTRACT_VERSION}+lq2x9a`,
    options: (paths) => {
      writeFileSync(join(paths.directory, 'token'), `${'a'.repeat(32)}\n`);

      return {
        principals: new Map([['gw', ['local']]]),
        listen: { host: '127.0.0.1', port: 0, tokenFile: join(paths.directory, 'token') },
      };
    },
  });

  const prober = createDaemonClient(daemon.socketPath);

  registerTestCleanup(() => {
    prober.stop();
  });

  const hello = await prober.sendHello(daemon.build);

  const warnings: string[] = [];

  const caller = createGatewayDaemonCaller({
    daemon: buildMockRegistryDaemon({
      name: 'cloud',
      address: { host: '127.0.0.1', port: Number(daemon.daemon.listenPort) },
      daemonID: String(hello['daemonID']),
      token: 'a'.repeat(32),
    }),
    build: 'atc-gateway/test',
    onWarning: (message) => {
      warnings.push(message);
    },
    openChannel: (address) => createDaemonClient({ hostname: address.host, port: address.port }),
  });

  registerTestCleanup(() => caller.stop());

  await caller.sendRequest('session.list', {}, { id: 'gw', name: 'Lantern Notes' });

  expect(warnings).toStrictEqual([]);
});

test('it serves a daemon on a later release major that speaks the same contract major', async () => {
  const daemon = await startTestDaemon({
    prefix: 'atc-daemon-caller-',
    build: 'atc/99.0.0+lq2x9a',
    options: (paths) => {
      writeFileSync(join(paths.directory, 'token'), `${'a'.repeat(32)}\n`);

      return {
        principals: new Map([['gw', ['local']]]),
        listen: { host: '127.0.0.1', port: 0, tokenFile: join(paths.directory, 'token') },
      };
    },
  });

  const prober = createDaemonClient(daemon.socketPath);

  registerTestCleanup(() => {
    prober.stop();
  });

  const hello = await prober.sendHello(daemon.build);

  const caller = createGatewayDaemonCaller({
    daemon: buildMockRegistryDaemon({
      name: 'cloud',
      address: { host: '127.0.0.1', port: Number(daemon.daemon.listenPort) },
      daemonID: String(hello['daemonID']),
      token: 'a'.repeat(32),
    }),
    build: 'atc-gateway/test',
    onWarning: () => {},
    openChannel: (address) => createDaemonClient({ hostname: address.host, port: address.port }),
  });

  registerTestCleanup(() => caller.stop());

  const listed = await caller.sendRequest('session.list', {}, { id: 'gw', name: 'Lantern Notes' });

  expect(listed).toStrictEqual({ sessions: [] });
});

test('it refuses a daemon that refuses its protocol version as daemon_mismatched, in the words of the daemon', async () => {
  const legacy = startStubLegacyDaemon(
    { hostname: '127.0.0.1', port: 0 },
    { protocol: PROTOCOL_V + 1 },
  );

  invariant(legacy.port !== null, 'the stub daemon bound no TCP port');

  const caller = createGatewayDaemonCaller({
    daemon: buildMockRegistryDaemon({
      name: 'cloud',
      address: { host: '127.0.0.1', port: legacy.port },
      daemonID: 'd-legacy',
      token: 'a'.repeat(32),
    }),
    build: 'atc-gateway/test',
    onWarning: () => {},
    openChannel: (address) => createDaemonClient({ hostname: address.host, port: address.port }),
  });

  registerTestCleanup(() => caller.stop());

  await expect(caller.readHello()).rejects.toMatchObject({
    code: 'daemon_unavailable',
    message: `daemon 'cloud' refused this gateway's protocol version: atc-gateway/test speaks protocol v${PROTOCOL_V}, daemon atc/legacy-build speaks v${PROTOCOL_V + 1}; restart the daemon so both run the same build`,
    data: { daemon: 'cloud', reason: 'daemon_mismatched' },
  });
});

test('it refuses a daemon whose handshake lists a feature that is not a string as daemon_mismatched', async () => {
  const legacy = startStubLegacyDaemon(
    { hostname: '127.0.0.1', port: 0 },
    {
      replies: {
        'daemon.hello': {
          daemon: `atc/${CONTRACT_VERSION}+lq2x9a`,
          daemonID: 'd-legacy',
          limits: { maxLine: 1_048_576, maxChunk: 65_536 },
          lastUsedAgent: 'claude',
          features: ['events.read.from-start', 42],
        },
      },
    },
  );

  invariant(legacy.port !== null, 'the stub daemon bound no TCP port');

  const caller = createGatewayDaemonCaller({
    daemon: buildMockRegistryDaemon({
      name: 'cloud',
      address: { host: '127.0.0.1', port: legacy.port },
      daemonID: 'd-legacy',
      token: 'a'.repeat(32),
    }),
    build: 'atc-gateway/test',
    onWarning: () => {},
    openChannel: (address) => createDaemonClient({ hostname: address.host, port: address.port }),
  });

  registerTestCleanup(() => caller.stop());

  await expect(caller.readHello()).rejects.toMatchObject({
    code: 'daemon_unavailable',
    data: { daemon: 'cloud', reason: 'daemon_mismatched' },
  });
});

test.each([
  ['an older', CONTRACT_MAJOR - 1, 'upgrade the daemon'],
  ['a newer', CONTRACT_MAJOR + 1, 'upgrade the gateway'],
])(
  'it refuses a daemon that answers with %s contract major, saying what to upgrade, and sends it nothing more',
  async (_label, major, remedy) => {
    const stub = startStubLegacyDaemon(
      { hostname: '127.0.0.1', port: 0 },
      {
        replies: {
          'daemon.hello': {
            daemon: `atc/${CONTRACT_VERSION}+lq2x9a`,
            daemonID: 'd-legacy',
            major,
            limits: { maxLine: 1_048_576, maxChunk: 65_536 },
            lastUsedAgent: 'claude',
            features: DAEMON_FEATURES,
          },
          'session.list': { sessions: [] },
        },
      },
    );

    invariant(stub.port !== null, 'the stub daemon bound no TCP port');

    const caller = createGatewayDaemonCaller({
      daemon: buildMockRegistryDaemon({
        name: 'cloud',
        address: { host: '127.0.0.1', port: stub.port },
        daemonID: 'd-legacy',
        token: 'a'.repeat(32),
      }),
      build: 'atc-gateway/test',
      onWarning: () => {},
      openChannel: (address) => createDaemonClient({ hostname: address.host, port: address.port }),
    });

    registerTestCleanup(() => caller.stop());

    await expect(caller.readHello()).rejects.toMatchObject({
      code: 'daemon_unavailable',
      message: expect.stringContaining(remedy),
      data: { daemon: 'cloud', reason: 'daemon_mismatched' },
    });

    expect(stub.requests.map((request) => request.method)).toStrictEqual(['daemon.hello']);
  },
);

test('it serves a daemon on the contract version that lacks a feature and warns once per connection', async () => {
  const legacy = startStubLegacyDaemon(
    { hostname: '127.0.0.1', port: 0 },
    {
      replies: {
        'daemon.hello': {
          daemon: `atc/${CONTRACT_VERSION}+lq2x9a`,
          daemonID: 'd-legacy',
          limits: { maxLine: 1_048_576, maxChunk: 65_536 },
          lastUsedAgent: 'claude',
          features: ['events.read.from-start', 'daemon.hello.viewer'],
        },
        'session.list': { sessions: [] },
      },
    },
  );

  invariant(legacy.port !== null, 'the stub daemon bound no TCP port');

  const warnings: string[] = [];

  const caller = createGatewayDaemonCaller({
    daemon: buildMockRegistryDaemon({
      name: 'cloud',
      address: { host: '127.0.0.1', port: legacy.port },
      daemonID: 'd-legacy',
      token: 'a'.repeat(32),
    }),
    build: 'atc-gateway/test',
    onWarning: (message) => {
      warnings.push(message);
    },
    openChannel: (address) => createDaemonClient({ hostname: address.host, port: address.port }),
  });

  registerTestCleanup(() => caller.stop());

  const listed = [
    await caller.sendRequest('session.list', {}, { id: 'gw', name: 'Lantern Notes' }),
    await caller.sendRequest('session.list', {}, { id: 'gw', name: 'Lantern Notes' }),
  ];

  expect(listed).toStrictEqual([{ sessions: [] }, { sessions: [] }]);

  expect(warnings).toStrictEqual([
    `daemon 'cloud' runs atc/${CONTRACT_VERSION}+lq2x9a, which lacks session.forget.workspace, session.host, full-replay, session.headless; a call that needs one fails`,
  ]);
});

test('it refuses a session read of a given turn as feature_missing on a daemon without headless sessions, and sends nothing', async () => {
  const legacy = startStubLegacyDaemon(
    { hostname: '127.0.0.1', port: 0 },
    {
      replies: {
        'daemon.hello': {
          daemon: `atc/${CONTRACT_VERSION}+lq2x9a`,
          daemonID: 'd-legacy',
          limits: { maxLine: 1_048_576, maxChunk: 65_536 },
          lastUsedAgent: 'claude',
          features: ['events.read.from-start', 'daemon.hello.viewer'],
        },
        'session.get': { session: {} },
      },
    },
  );

  invariant(legacy.port !== null, 'the stub daemon bound no TCP port');

  const caller = createGatewayDaemonCaller({
    daemon: buildMockRegistryDaemon({
      name: 'cloud',
      address: { host: '127.0.0.1', port: legacy.port },
      daemonID: 'd-legacy',
      token: 'a'.repeat(32),
    }),
    build: 'atc-gateway/test',
    onWarning: () => {},
    openChannel: (address) => createDaemonClient({ hostname: address.host, port: address.port }),
  });

  registerTestCleanup(() => caller.stop());

  const read = caller.sendRequest(
    'session.get',
    { session: 's1', turn: 1 },
    { id: 'gw', name: 'Lantern Notes' },
  );

  await expect(read).rejects.toMatchObject({ code: 'feature_missing' });

  expect(legacy.requests.map((request) => request.method)).toStrictEqual(['daemon.hello']);
});

test('it warns once per connection about a daemon whose build names no version and that sends no major', async () => {
  const stub = startStubLegacyDaemon(
    { hostname: '127.0.0.1', port: 0 },
    {
      replies: {
        'daemon.hello': {
          daemon: 'atc/test-build',
          daemonID: 'd-legacy',
          limits: { maxLine: 1_048_576, maxChunk: 65_536 },
          lastUsedAgent: 'claude',
          features: DAEMON_FEATURES,
        },
        'session.list': { sessions: [] },
      },
    },
  );

  invariant(stub.port !== null, 'the stub daemon bound no TCP port');

  const warnings: string[] = [];

  const caller = createGatewayDaemonCaller({
    daemon: buildMockRegistryDaemon({
      name: 'cloud',
      address: { host: '127.0.0.1', port: stub.port },
      daemonID: 'd-legacy',
      token: 'a'.repeat(32),
    }),
    build: 'atc-gateway/test',
    onWarning: (message) => {
      warnings.push(message);
    },
    openChannel: (address) => createDaemonClient({ hostname: address.host, port: address.port }),
  });

  registerTestCleanup(() => caller.stop());

  await caller.sendRequest('session.list', {}, { id: 'gw', name: 'Lantern Notes' });
  await caller.sendRequest('session.list', {}, { id: 'gw', name: 'Lantern Notes' });

  expect(warnings).toStrictEqual([
    "daemon 'cloud' runs atc/test-build, which names no version, so the gateway cannot check its protocol",
  ]);
});
