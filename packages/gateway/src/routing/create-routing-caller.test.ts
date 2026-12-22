import { expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { getRecord } from '@atc/core/test-utils/get-record';
import { startTestDaemon } from '@atc/daemon/test-utils/start-test-daemon';
import { createFleetClient, createFleetRouter } from '@atc/fleet-api';
import { buildMockAgentAdapter } from '@atc/plugin-api/test-utils/build-mock-agent-adapter';
import { createDaemonClient } from '@atc/protocol/client';
import { startStubLegacyDaemon } from '@atc/protocol/test-utils/start-stub-legacy-daemon';
import { seedSweptIdempotencyKeys } from '@atc/store/test-utils/seed-swept-idempotency-keys';
import { FLEET_CONTRACT, GRANT_SCOPES } from '@atcx/contract';
import { CONTRACT_VERSION } from '@atcx/contract/light';
import { registerTestCleanup } from '@zgeoff/testing';
import { createTempDir } from '@zgeoff/testing/fs';
import { createDaemonPool } from '../daemons/create-daemon-pool';
import { buildBindingPayloadHash } from '../key-binding/build-binding-payload-hash';
import { createGatewayStore } from '../key-binding/create-gateway-store';
import { buildMockKeyBindingClaim } from '../test-utils/build-mock-key-binding-claim';
import { buildMockRegistryDaemon } from '../test-utils/build-mock-registry-daemon';
import { buildStubChannelOpener } from '../test-utils/build-stub-channel-opener';
import { openTestBindingDatabase } from '../test-utils/open-test-binding-database';
import { startCutProxy } from '../test-utils/start-cut-proxy';
import type { RegistryDaemon } from '../types';
import { createRoutingCaller } from './create-routing-caller';

async function setupTest() {
  const temporaryDirectory = createTempDir('atc-routing-caller-');

  writeFileSync(join(temporaryDirectory.path, 'token'), `${'a'.repeat(32)}\n`);

  const cloud = await startTestDaemon({
    prefix: 'atc-routing-cloud-',
    options: () => ({
      adapter: buildMockAgentAdapter({ takesMessages: true }),

      principals: new Map([['gw', ['local']]]),
      listen: { host: '127.0.0.1', port: 0, tokenFile: join(temporaryDirectory.path, 'token') },
    }),
  });

  const pc = await startTestDaemon({
    prefix: 'atc-routing-pc-',
    options: () => ({
      adapter: buildMockAgentAdapter(),

      principals: new Map([['gw', ['local']]]),
      listen: { host: '127.0.0.1', port: 0, tokenFile: join(temporaryDirectory.path, 'token') },
    }),
  });

  const cloudProber = createDaemonClient(cloud.socketPath);

  registerTestCleanup(() => {
    cloudProber.stop();
  });

  const pcProber = createDaemonClient(pc.socketPath);

  registerTestCleanup(() => {
    pcProber.stop();
  });

  const cloudHello = await cloudProber.sendHello(cloud.build);
  const pcHello = await pcProber.sendHello(pc.build);

  const cloudID = String(cloudHello['daemonID']);
  const pcID = String(pcHello['daemonID']);

  const registry = {
    daemons: new Map([
      [
        'cloud',
        buildMockRegistryDaemon({
          name: 'cloud',
          address: { host: '127.0.0.1', port: Number(cloud.daemon.listenPort) },
          daemonID: cloudID,
          token: 'a'.repeat(32),
        }),
      ],
      [
        'pc',
        buildMockRegistryDaemon({
          name: 'pc',
          address: { host: '127.0.0.1', port: Number(pc.daemon.listenPort) },
          daemonID: pcID,
          token: 'a'.repeat(32),
        }),
      ],
    ]),
    defaultDaemon: 'cloud',
  };

  const storePath = join(temporaryDirectory.path, 'gateway.db');
  const store = createGatewayStore(openTestBindingDatabase(storePath));

  registerTestCleanup(() => {
    store.stop();
  });

  const pool = createDaemonPool({
    registry,
    build: 'atc-gateway/test',
    onWarning: () => {},
    openChannel: (address) => createDaemonClient({ hostname: address.host, port: address.port }),
  });

  registerTestCleanup(() => pool.stop());

  return {
    directory: temporaryDirectory.path,
    cloud,
    pc,
    cloudID,
    registry,
    storePath,
    store,
    router: createRoutingCaller({ registry, pool, store, build: 'atc-gateway 1.0.0' }),
  };
}

test('it refuses a request that carries no verified client', async () => {
  const ctx = await setupTest();

  await expect(ctx.router.sendRequest('dirs.list')).rejects.toThrowWithMessage(
    Error,
    'the gateway sends a request only as the verified client of the call',
  );
});

test('it runs only one of two concurrent keyed spawns with one key on two daemons', async () => {
  const ctx = await setupTest();

  const params = { cwd: ctx.directory, resume: `a-${randomUUID()}`, idempotencyKey: 'spawn-both' };

  await Promise.allSettled([
    ctx.router.sendRequest(
      'session.spawn',
      { ...params, daemon: 'cloud' },
      { id: 'gw', name: 'Lantern Notes' },
    ),
    ctx.router.sendRequest(
      'session.spawn',
      { ...params, daemon: 'pc' },
      { id: 'gw', name: 'Lantern Notes' },
    ),
  ]);

  const listed = await Promise.all([
    ctx.cloud.client.sendRequest('session.list'),
    ctx.pc.client.sendRequest('session.list'),
  ]);

  expect(listed.flatMap((list) => [list['sessions']].flat())).toHaveLength(1);
});

test('it refuses the other of two concurrent keyed spawns with one key on two daemons as idempotency_conflict', async () => {
  const ctx = await setupTest();

  const params = { cwd: ctx.directory, resume: `a-${randomUUID()}`, idempotencyKey: 'spawn-both' };

  const outcomes = await Promise.allSettled([
    ctx.router.sendRequest(
      'session.spawn',
      { ...params, daemon: 'cloud' },
      { id: 'gw', name: 'Lantern Notes' },
    ),
    ctx.router.sendRequest(
      'session.spawn',
      { ...params, daemon: 'pc' },
      { id: 'gw', name: 'Lantern Notes' },
    ),
  ]);

  expect(outcomes.filter((outcome) => outcome.status === 'rejected')).toMatchObject([
    { status: 'rejected', reason: { code: 'idempotency_conflict' } },
  ]);
});

test('it answers two concurrent keyed spawns with one key on one daemon with the one session', async () => {
  const ctx = await setupTest();

  const params = { cwd: ctx.directory, resume: `a-${randomUUID()}`, idempotencyKey: 'spawn-twice' };

  const answers = await Promise.all([
    ctx.router.sendRequest('session.spawn', params, { id: 'gw', name: 'Lantern Notes' }),
    ctx.router.sendRequest('session.spawn', params, { id: 'gw', name: 'Lantern Notes' }),
  ]);

  const listed = await ctx.cloud.client.sendRequest('session.list');

  expect(listed['sessions']).toHaveLength(1);

  expect(getRecord(answers[0] ?? {}, 'session')['id']).toBe(
    getRecord(answers[1] ?? {}, 'session')['id'],
  );
});

test('it runs only one keyed spawn when another gateway binds its key to another daemon at once', async () => {
  const ctx = await setupTest();

  const otherStore = createGatewayStore(openTestBindingDatabase(ctx.storePath));

  registerTestCleanup(() => {
    otherStore.stop();
  });

  const otherPool = createDaemonPool({
    registry: ctx.registry,
    build: 'atc-gateway/test',
    onWarning: () => {},
    openChannel: (address) => createDaemonClient({ hostname: address.host, port: address.port }),
  });

  registerTestCleanup(() => otherPool.stop());

  const other = createRoutingCaller({
    registry: ctx.registry,
    pool: otherPool,
    store: otherStore,
    build: 'atc-gateway 1.0.0',
  });

  const params = {
    cwd: ctx.directory,
    resume: `a-${randomUUID()}`,
    idempotencyKey: 'spawn-shared',
  };

  await Promise.allSettled([
    ctx.router.sendRequest(
      'session.spawn',
      { ...params, daemon: 'cloud' },
      { id: 'gw', name: 'Lantern Notes' },
    ),
    other.sendRequest(
      'session.spawn',
      { ...params, daemon: 'pc' },
      { id: 'gw', name: 'Lantern Notes' },
    ),
  ]);

  const listed = await Promise.all([
    ctx.cloud.client.sendRequest('session.list'),
    ctx.pc.client.sendRequest('session.list'),
  ]);

  expect(listed.flatMap((list) => [list['sessions']].flat())).toHaveLength(1);
});

test('it refuses a keyed spawn whose key another gateway bound to another daemon first as idempotency_conflict', async () => {
  const ctx = await setupTest();

  const otherStore = createGatewayStore(openTestBindingDatabase(ctx.storePath));

  registerTestCleanup(() => {
    otherStore.stop();
  });

  const otherPool = createDaemonPool({
    registry: ctx.registry,
    build: 'atc-gateway/test',
    onWarning: () => {},
    openChannel: (address) => createDaemonClient({ hostname: address.host, port: address.port }),
  });

  registerTestCleanup(() => otherPool.stop());

  const other = createRoutingCaller({
    registry: ctx.registry,
    pool: otherPool,
    store: otherStore,
    build: 'atc-gateway 1.0.0',
  });

  const params = {
    cwd: ctx.directory,
    resume: `a-${randomUUID()}`,
    idempotencyKey: 'spawn-shared',
  };

  const outcomes = await Promise.allSettled([
    ctx.router.sendRequest(
      'session.spawn',
      { ...params, daemon: 'cloud' },
      { id: 'gw', name: 'Lantern Notes' },
    ),
    other.sendRequest(
      'session.spawn',
      { ...params, daemon: 'pc' },
      { id: 'gw', name: 'Lantern Notes' },
    ),
  ]);

  expect(outcomes.filter((outcome) => outcome.status === 'rejected')).toMatchObject([
    { status: 'rejected', reason: { code: 'idempotency_conflict' } },
  ]);
});

test("it keeps another call's completed binding when a call that found none is refused before sending", async () => {
  const ctx = await setupTest();

  startStubLegacyDaemon(join(ctx.directory, 'legacy.sock'), {
    replies: {
      'daemon.hello': {
        daemon: 'atc/legacy-build',
        daemonID: 'd-other',
        idempotency: { completedRetentionMs: 86_400_000 },
      },
    },
  });

  const heldOpener = buildStubChannelOpener(
    [() => createDaemonClient(join(ctx.directory, 'legacy.sock'))],
    { holdDial: 1 },
  );

  const heldStore = createGatewayStore(openTestBindingDatabase(ctx.storePath));

  registerTestCleanup(() => {
    heldStore.stop();
  });

  const heldPool = createDaemonPool({
    registry: ctx.registry,
    build: 'atc-gateway/test',
    onWarning: () => {},
    openChannel: heldOpener.open,
  });

  registerTestCleanup(() => heldPool.stop());

  const heldRouter = createRoutingCaller({
    build: 'atc-gateway 1.0.0',
    registry: ctx.registry,
    pool: heldPool,
    store: heldStore,
  });

  const params = { cwd: ctx.directory, resume: `a-${randomUUID()}`, idempotencyKey: 'spawn-kept' };
  const held = heldRouter.sendRequest('session.spawn', params, { id: 'gw', name: 'Lantern Notes' });

  await heldOpener.waitForHeld();
  await ctx.router.sendRequest('session.spawn', params, { id: 'gw', name: 'Lantern Notes' });

  heldOpener.releaseHeld();

  await Promise.allSettled([held]);

  const retried = ctx.router.sendRequest(
    'session.spawn',
    { ...params, daemon: 'pc' },
    { id: 'gw', name: 'Lantern Notes' },
  );

  await expect(retried).rejects.toMatchObject({ code: 'idempotency_conflict' });
  await expect(ctx.pc.client.sendRequest('session.list')).resolves.toStrictEqual({ sessions: [] });
});

test('it resends an uncertain keyed spawn replay-only, so a retry after the daemon swept the key spawns nothing and answers outcome_unknown', async () => {
  const ctx = await setupTest();

  const proxy = startCutProxy({
    target: { hostname: '127.0.0.1', port: Number(ctx.cloud.daemon.listenPort) },
    method: 'session.spawn',
    cuts: 2,
    mode: 'close',
  });

  const registry = {
    daemons: new Map([
      [
        'cloud',
        buildMockRegistryDaemon({
          name: 'cloud',
          address: { host: '127.0.0.1', port: proxy.port },
          daemonID: ctx.cloudID,
          token: 'a'.repeat(32),
        }),
      ],
    ]),
    defaultDaemon: 'cloud',
  };

  const pool = createDaemonPool({
    registry,
    build: 'atc-gateway/test',
    onWarning: () => {},
    openChannel: (address) => createDaemonClient({ hostname: address.host, port: address.port }),
  });

  registerTestCleanup(() => pool.stop());

  const router = createRoutingCaller({
    registry,
    pool,
    store: ctx.store,
    build: 'atc-gateway 1.0.0',
  });

  const params = { cwd: ctx.directory, resume: `a-${randomUUID()}`, idempotencyKey: 'spawn-late' };

  await Promise.allSettled([
    router.sendRequest('session.spawn', params, { id: 'gw', name: 'Lantern Notes' }),
  ]);

  await seedSweptIdempotencyKeys({ dbPath: ctx.cloud.dbPath });

  const retried = router.sendRequest('session.spawn', params, { id: 'gw', name: 'Lantern Notes' });

  await expect(retried).rejects.toMatchObject({ code: 'outcome_unknown' });

  expect(proxy.countRequests()).toBe(3);

  await expect(ctx.cloud.client.sendRequest('session.list')).resolves.toStrictEqual({
    sessions: [expect.anything()],
  });
});

test('it spawns nothing for a queued keyed resend that reaches the daemon after its sweep', async () => {
  const ctx = await setupTest();

  const proxy = startCutProxy({
    target: { hostname: '127.0.0.1', port: Number(ctx.cloud.daemon.listenPort) },
    method: 'session.spawn',
    cuts: 2,
    mode: 'close',
  });

  const registry = {
    daemons: new Map([
      [
        'cloud',
        buildMockRegistryDaemon({
          name: 'cloud',
          address: { host: '127.0.0.1', port: proxy.port },
          daemonID: ctx.cloudID,
          token: 'a'.repeat(32),
        }),
      ],
    ]),
    defaultDaemon: 'cloud',
  };

  const opener = buildStubChannelOpener(
    [
      (address: RegistryDaemon['address']) =>
        createDaemonClient({ hostname: address.host, port: address.port }),
    ],
    { holdDial: 3 },
  );

  const pool = createDaemonPool({
    registry,
    build: 'atc-gateway/test',
    openChannel: opener.open,
    onWarning: () => {},
  });

  registerTestCleanup(() => pool.stop());

  const router = createRoutingCaller({
    registry,
    pool,
    store: ctx.store,
    build: 'atc-gateway 1.0.0',
  });

  const params = {
    cwd: ctx.directory,
    resume: `a-${randomUUID()}`,
    idempotencyKey: 'spawn-queued',
  };

  await Promise.allSettled([
    router.sendRequest('session.spawn', params, { id: 'gw', name: 'Lantern Notes' }),
  ]);

  const retried = router.sendRequest('session.spawn', params, { id: 'gw', name: 'Lantern Notes' });

  await opener.waitForHeld();

  await seedSweptIdempotencyKeys({ dbPath: ctx.cloud.dbPath });

  opener.releaseHeld();

  await expect(retried).rejects.toMatchObject({ code: 'outcome_unknown' });

  expect(proxy.countRequests()).toBe(3);

  await expect(ctx.cloud.client.sendRequest('session.list')).resolves.toStrictEqual({
    sessions: [expect.anything()],
  });
});

test('it spawns nothing for a keyed spawn whose first send never reached the daemon, and keeps its binding uncertain', async () => {
  const ctx = await setupTest();

  const proxy = startCutProxy({
    target: { hostname: '127.0.0.1', port: Number(ctx.cloud.daemon.listenPort) },
    method: 'session.spawn',
    cuts: 1,
    mode: 'drop',
  });

  const registry = {
    daemons: new Map([
      [
        'cloud',
        buildMockRegistryDaemon({
          name: 'cloud',
          address: { host: '127.0.0.1', port: proxy.port },
          daemonID: ctx.cloudID,
          token: 'a'.repeat(32),
        }),
      ],
    ]),
    defaultDaemon: 'cloud',
  };

  const pool = createDaemonPool({
    registry,
    build: 'atc-gateway/test',
    onWarning: () => {},
    openChannel: (address) => createDaemonClient({ hostname: address.host, port: address.port }),
  });

  registerTestCleanup(() => pool.stop());

  const router = createRoutingCaller({
    registry,
    pool,
    store: ctx.store,
    build: 'atc-gateway 1.0.0',
  });

  const params = {
    cwd: ctx.directory,
    resume: `a-${randomUUID()}`,
    idempotencyKey: 'spawn-dropped',
  };

  await Promise.allSettled([
    router.sendRequest('session.spawn', params, { id: 'gw', name: 'Lantern Notes' }),
  ]);

  const retried = router.sendRequest('session.spawn', params, { id: 'gw', name: 'Lantern Notes' });

  await expect(retried).rejects.toMatchObject({ code: 'outcome_unknown' });

  expect(proxy.countRequests()).toBe(3);

  await expect(ctx.cloud.client.sendRequest('session.list')).resolves.toStrictEqual({
    sessions: [],
  });

  expect(ctx.store.findBinding('gw', 'session.spawn', 'spawn-dropped')).toStrictEqual({
    principal: 'gw',
    operation: 'session.spawn',
    key: 'spawn-dropped',
    daemon: 'cloud',
    daemonID: ctx.cloudID,
    retentionMs: 86_400_000,
    payloadHash: buildBindingPayloadHash(params),
    claimID: expect.toBeString(),
    outcome: 'uncertain',
    outcomeAt: expect.toBeNumber(),
    sentAt: expect.toBeNumber(),
    effectRef: null,
  });
});

test('it runs one of two concurrent keyed spawns with one key from two gateways on one binding store', async () => {
  const ctx = await setupTest();

  const otherStore = createGatewayStore(openTestBindingDatabase(ctx.storePath));

  registerTestCleanup(() => {
    otherStore.stop();
  });

  const otherPool = createDaemonPool({
    registry: ctx.registry,
    build: 'atc-gateway/test',
    onWarning: () => {},
    openChannel: (address) => createDaemonClient({ hostname: address.host, port: address.port }),
  });

  registerTestCleanup(() => otherPool.stop());

  const other = createRoutingCaller({
    registry: ctx.registry,
    pool: otherPool,
    store: otherStore,
    build: 'atc-gateway 1.0.0',
  });

  const params = {
    cwd: ctx.directory,
    resume: `a-${randomUUID()}`,
    idempotencyKey: 'spawn-racing',
  };

  const outcomes = await Promise.allSettled([
    ctx.router.sendRequest('session.spawn', params, { id: 'gw', name: 'Lantern Notes' }),
    other.sendRequest('session.spawn', params, { id: 'gw', name: 'Lantern Notes' }),
  ]);

  await expect(ctx.cloud.client.sendRequest('session.list')).resolves.toStrictEqual({
    sessions: [expect.anything()],
  });

  expect(outcomes).toPartiallyContain({ status: 'fulfilled' });
});

test('it makes the first send of a binding a gateway restart left claimed but unsent', async () => {
  const ctx = await setupTest();

  const params = {
    cwd: ctx.directory,
    resume: `a-${randomUUID()}`,
    idempotencyKey: 'spawn-unsent',
  };

  ctx.store.claimBinding(
    buildMockKeyBindingClaim({
      principal: 'gw',
      operation: 'session.spawn',
      key: 'spawn-unsent',
      daemon: 'cloud',
      daemonID: ctx.cloudID,
      retentionMs: 86_400_000,
      payloadHash: buildBindingPayloadHash(params),
    }),
    Date.now(),
  );

  const spawned = await ctx.router.sendRequest('session.spawn', params, {
    id: 'gw',
    name: 'Lantern Notes',
  });

  const listed = await ctx.cloud.client.sendRequest('session.list');

  expect(
    [listed['sessions']]
      .flat()
      .map(
        (session) =>
          `cloud.${ctx.cloudID.slice(0, 8)}.${String(getRecord({ session }, 'session')['id'])}`,
      ),
  ).toStrictEqual([String(getRecord(spawned, 'session')['id'])]);
});

test('it replays the first send of a binding a gateway restart left claimed but unsent', async () => {
  const ctx = await setupTest();

  const params = {
    cwd: ctx.directory,
    resume: `a-${randomUUID()}`,
    idempotencyKey: 'spawn-unsent',
  };

  ctx.store.claimBinding(
    buildMockKeyBindingClaim({
      principal: 'gw',
      operation: 'session.spawn',
      key: 'spawn-unsent',
      daemon: 'cloud',
      daemonID: ctx.cloudID,
      retentionMs: 86_400_000,
      payloadHash: buildBindingPayloadHash(params),
    }),
    Date.now(),
  );

  const spawned = await ctx.router.sendRequest('session.spawn', params, {
    id: 'gw',
    name: 'Lantern Notes',
  });

  const replayed = await ctx.router.sendRequest('session.spawn', params, {
    id: 'gw',
    name: 'Lantern Notes',
  });

  expect(getRecord(replayed, 'session')['id']).toBe(getRecord(spawned, 'session')['id']);

  await expect(ctx.cloud.client.sendRequest('session.list')).resolves.toStrictEqual({
    sessions: [expect.anything()],
  });
});

test('it spawns nothing for a binding a gateway restart left sent but unanswered when the daemon holds no key, and returns its effectRef', async () => {
  const ctx = await setupTest();

  const params = { cwd: ctx.directory, resume: `a-${randomUUID()}`, idempotencyKey: 'spawn-sent' };

  ctx.store.claimBinding(
    buildMockKeyBindingClaim({
      principal: 'gw',
      operation: 'session.spawn',
      key: 'spawn-sent',
      daemon: 'cloud',
      daemonID: ctx.cloudID,
      retentionMs: 86_400_000,
      payloadHash: buildBindingPayloadHash(params),
    }),
    Date.now(),
  );

  ctx.store.claimFirstSend('gw', 'session.spawn', 'spawn-sent', Date.now());

  ctx.store.updateOutcome('gw', 'session.spawn', 'spawn-sent', {
    outcome: 'uncertain',
    now: Date.now(),
    effectRef: 's-lost',
  });

  const retried = ctx.router.sendRequest('session.spawn', params, {
    id: 'gw',
    name: 'Lantern Notes',
  });

  await expect(retried).rejects.toMatchObject({
    code: 'outcome_unknown',
    data: { effectRef: `cloud.${ctx.cloudID.slice(0, 8)}.s-lost`, effectRefIsCached: true },
  });

  await expect(ctx.cloud.client.sendRequest('session.list')).resolves.toStrictEqual({
    sessions: [],
  });
});

test("it refuses a keyed message as idempotency_conflict when the key's first send gave the client's name as its from", async () => {
  const ctx = await setupTest();

  const spawned = await ctx.router.sendRequest(
    'session.spawn',
    { cwd: ctx.directory, resume: `a-${randomUUID()}` },
    { id: 'gw', name: 'Lantern Notes' },
  );

  const session = getRecord(spawned, 'session')['id'];

  await ctx.router.sendRequest(
    'session.message',
    {
      session,
      text: 'check the tide tables',
      from: 'Lantern Notes',
      idempotencyKey: 'message-upgrade',
    },
    { id: 'gw', name: 'Lantern Notes' },
  );

  const retried = ctx.router.sendRequest(
    'session.message',
    { session, text: 'check the tide tables', idempotencyKey: 'message-upgrade' },
    { id: 'gw', name: 'Lantern Notes' },
  );

  await expect(retried).rejects.toMatchObject({ code: 'idempotency_conflict' });
});

test('it replays a keyed spawn sent before a gateway restart from the key the daemon holds, with no idempotency_conflict', async () => {
  const ctx = await setupTest();

  const proxy = startCutProxy({
    target: { hostname: '127.0.0.1', port: Number(ctx.cloud.daemon.listenPort) },
    method: 'session.spawn',
    cuts: 2,
    mode: 'close',
  });

  const registry = {
    daemons: new Map([
      [
        'cloud',
        buildMockRegistryDaemon({
          name: 'cloud',
          address: { host: '127.0.0.1', port: proxy.port },
          daemonID: ctx.cloudID,
          token: 'a'.repeat(32),
        }),
      ],
    ]),
    defaultDaemon: 'cloud',
  };

  const beforeStore = createGatewayStore(openTestBindingDatabase(ctx.storePath));

  registerTestCleanup(() => {
    beforeStore.stop();
  });

  const beforePool = createDaemonPool({
    registry,
    build: 'atc-gateway/test',
    onWarning: () => {},
    openChannel: (address) => createDaemonClient({ hostname: address.host, port: address.port }),
  });

  registerTestCleanup(() => beforePool.stop());

  const before = createRoutingCaller({
    registry,
    pool: beforePool,
    store: beforeStore,
    build: 'atc-gateway 1.0.0',
  });

  const params = {
    cwd: ctx.directory,
    resume: `a-${randomUUID()}`,
    idempotencyKey: 'spawn-restart',
  };

  await Promise.allSettled([
    before.sendRequest('session.spawn', params, { id: 'gw', name: 'Lantern Notes' }),
  ]);

  const replayed = await ctx.router.sendRequest('session.spawn', params, {
    id: 'gw',
    name: 'Lantern Notes',
  });

  const listed = await ctx.cloud.client.sendRequest('session.list');

  expect(
    [listed['sessions']]
      .flat()
      .map(
        (session) =>
          `cloud.${ctx.cloudID.slice(0, 8)}.${String(getRecord({ session }, 'session')['id'])}`,
      ),
  ).toStrictEqual([String(getRecord(replayed, 'session')['id'])]);
});

test('it answers outcome_unknown for a keyed spawn sent before a gateway restart once the daemon swept its key', async () => {
  const ctx = await setupTest();

  const proxy = startCutProxy({
    target: { hostname: '127.0.0.1', port: Number(ctx.cloud.daemon.listenPort) },
    method: 'session.spawn',
    cuts: 2,
    mode: 'close',
  });

  const registry = {
    daemons: new Map([
      [
        'cloud',
        buildMockRegistryDaemon({
          name: 'cloud',
          address: { host: '127.0.0.1', port: proxy.port },
          daemonID: ctx.cloudID,
          token: 'a'.repeat(32),
        }),
      ],
    ]),
    defaultDaemon: 'cloud',
  };

  const beforeStore = createGatewayStore(openTestBindingDatabase(ctx.storePath));

  registerTestCleanup(() => {
    beforeStore.stop();
  });

  const beforePool = createDaemonPool({
    registry,
    build: 'atc-gateway/test',
    onWarning: () => {},
    openChannel: (address) => createDaemonClient({ hostname: address.host, port: address.port }),
  });

  registerTestCleanup(() => beforePool.stop());

  const before = createRoutingCaller({
    registry,
    pool: beforePool,
    store: beforeStore,
    build: 'atc-gateway 1.0.0',
  });

  const params = { cwd: ctx.directory, resume: `a-${randomUUID()}`, idempotencyKey: 'spawn-swept' };

  await Promise.allSettled([
    before.sendRequest('session.spawn', params, { id: 'gw', name: 'Lantern Notes' }),
  ]);

  await seedSweptIdempotencyKeys({ dbPath: ctx.cloud.dbPath });

  const retried = ctx.router.sendRequest('session.spawn', params, {
    id: 'gw',
    name: 'Lantern Notes',
  });

  await expect(retried).rejects.toMatchObject({ code: 'outcome_unknown' });

  await expect(ctx.cloud.client.sendRequest('session.list')).resolves.toStrictEqual({
    sessions: [expect.anything()],
  });
});

test("it passes each daemon's agent and target broker fields through agents.list unchanged", async () => {
  const ctx = await setupTest();
  const direct = await ctx.cloud.client.sendRequest('agents.list');

  const fanned = await ctx.router.sendRequest(
    'agents.list',
    {},
    { id: 'gw', name: 'Lantern Notes' },
  );

  const cloud = getRecord(getRecord(fanned, 'daemons'), 'cloud');

  expect<Record<string, unknown>>({
    agents: cloud['agents'],
    targets: cloud['targets'],
  }).toStrictEqual({
    agents: [expect.objectContaining({ id: 'claude', brokerAuth: false })],
    targets: [expect.objectContaining({ id: 'local', brokerAuth: false })],
  });

  expect<Record<string, unknown>>({
    agents: cloud['agents'],
    targets: cloud['targets'],
  }).toStrictEqual({ agents: direct['agents'], targets: direct['targets'] });
});

test('it refuses a daemon param the registry does not hold as bad_args', async () => {
  const ctx = await setupTest();

  await expect(
    ctx.router.sendRequest('dirs.list', { daemon: 'nope' }, { id: 'gw', name: 'Lantern Notes' }),
  ).rejects.toMatchObject({ code: 'bad_args', message: "no daemon 'nope' in this gateway" });
});

test('it refuses a call whose ids belong to another daemon than its daemon param as bad_args', async () => {
  const ctx = await setupTest();

  await expect(
    ctx.router.sendRequest(
      'session.get',
      { session: `cloud.${ctx.cloudID.slice(0, 8)}.s1`, daemon: 'pc' },
      { id: 'gw', name: 'Lantern Notes' },
    ),
  ).rejects.toMatchObject({
    code: 'bad_args',
    message: "the call's ids belong to daemon 'cloud', not 'pc'",
  });
});

test('it answers daemons.list with the gateway build and contract and the features each daemon announced', async () => {
  const ctx = await setupTest();

  const answer = await ctx.router.sendRequest(
    'daemons.list',
    {},
    { id: 'gw', name: 'Lantern Notes' },
  );

  expect(answer).toStrictEqual({
    daemons: [
      {
        name: 'cloud',
        state: 'up',
        build: expect.toBeString(),
        daemonID: ctx.cloudID,
        features: expect.toBeArray(),
      },
      expect.objectContaining({ name: 'pc', state: 'up', features: expect.toBeArray() }),
    ],
    defaultDaemon: 'cloud',
    build: 'atc-gateway 1.0.0',
    contract: CONTRACT_VERSION,
  });
});

test('it starts a stopped session again through the gateway by the id it handed out', async () => {
  const ctx = await setupTest();

  const principal = { id: 'gw', name: 'Harbor Desk' };

  const spawned = await ctx.router.sendRequest(
    'session.spawn',
    { cwd: ctx.directory, resume: `a-${randomUUID()}` },
    principal,
  );

  const id = getRecord(spawned, 'session')['id'];

  const fleet = createFleetClient(
    createFleetRouter({ caller: ctx.router, contract: FLEET_CONTRACT }),
    {
      principal,
      scopes: GRANT_SCOPES,
    },
  );

  await fleet.session.kill({ session: id });

  const adopted = await fleet.session.adopt({ session: id });
  const got = await ctx.router.sendRequest('session.get', { session: id }, principal);

  expect(adopted).toStrictEqual({});
  expect(getRecord(got, 'session')['alive']).toBe(true);
});

test('it refuses session.auth.rebind through the gateway as unauthorized, since the gateway acts as a remote client', async () => {
  const ctx = await setupTest();

  const principal = { id: 'gw', name: 'Harbor Desk' };

  const spawned = await ctx.router.sendRequest(
    'session.spawn',
    { cwd: ctx.directory, resume: `a-${randomUUID()}` },
    principal,
  );

  const fleet = createFleetClient(
    createFleetRouter({ caller: ctx.router, contract: FLEET_CONTRACT }),
    {
      principal,
      scopes: GRANT_SCOPES,
    },
  );

  const rebound = fleet.session.auth.rebind({ session: getRecord(spawned, 'session')['id'] });

  await expect(rebound).rejects.toMatchObject({ code: 'unauthorized' });
});

test('it lists the features of a daemon exactly as its hello reply gave them', async () => {
  const ctx = await setupTest();
  const hello = await ctx.cloud.client.sendHello(ctx.cloud.build);

  const answer = await ctx.router.sendRequest(
    'daemons.list',
    {},
    { id: 'gw', name: 'Lantern Notes' },
  );

  expect(answer).toMatchObject({
    daemons: [{ name: 'cloud', features: hello['features'] }, expect.anything()],
  });
});
