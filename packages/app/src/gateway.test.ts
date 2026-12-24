import { expect, test } from 'bun:test';
import { randomBytes } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { CACHED_EFFECT_REF_MARK } from '@atc/core';
import { getRecord } from '@atc/core/test-utils/get-record';
import { readJSONRecord } from '@atc/core/test-utils/read-json-record';
import { buildStubHeadlessTurns } from '@atc/daemon/test-utils/build-stub-headless-turns';
import { createFleetRouter } from '@atc/fleet-api';
import { buildBindingPayloadHash, createGatewayStore, openGatewayCaller } from '@atc/gateway';
import { buildMockKeyBindingClaim } from '@atc/gateway/test-utils/build-mock-key-binding-claim';
import { buildMockRegistryDaemon } from '@atc/gateway/test-utils/build-mock-registry-daemon';
import { openTestBindingDatabase } from '@atc/gateway/test-utils/open-test-binding-database';
import { mintServiceSecret, startMCPHTTPServer } from '@atc/mcp';
import { createMigratedAuthDB } from '@atc/mcp/test-utils/create-migrated-auth-db';
import { openTestAuthDatabase } from '@atc/mcp/test-utils/open-test-auth-database';
import { readEventStream } from '@atc/mcp/test-utils/read-event-stream';
import { readSecurityEvent } from '@atc/mcp/test-utils/read-security-event';
import { runMCPTokenGrant } from '@atc/mcp/test-utils/run-mcp-token-grant';
import { runPasskeyEnrollment } from '@atc/mcp/test-utils/run-passkey-enrollment';
import { sendMCPRequest } from '@atc/mcp/test-utils/send-mcp-request';
import { buildMockAgentAdapter } from '@atc/plugin-api/test-utils/build-mock-agent-adapter';
import { buildMockTurnUsage } from '@atc/plugin-api/test-utils/build-mock-turn-usage';
import { createDaemonClient } from '@atc/protocol/client';
import { startStubLegacyDaemon } from '@atc/protocol/test-utils/start-stub-legacy-daemon';
import { connectGateway } from '@atcx/client/gateway';
import { EJECT_DEFAULT_PROMPT, FLEET_CONTRACT, GRANT_SCOPES } from '@atcx/contract';
import { AtcError, CONTRACT_MAJOR, CONTRACT_VERSION } from '@atcx/contract/light';
import { buildStubAuthenticator } from '@zgeoff/mcp-auth/testing';
import { registerTestCleanup, waitFor } from '@zgeoff/testing';
import { createTempDir } from '@zgeoff/testing/fs';
import invariant from 'tiny-invariant';
import { openTestAuthAdmin } from './test-utils/open-test-auth-admin';
import { startTestDaemon } from './test-utils/start-test-daemon';

async function setupTest() {
  const temporaryDirectory = createTempDir('atc-gateway-rpc-');
  const authDBPath = join(temporaryDirectory.path, 'mcp-auth.db');

  await createMigratedAuthDB(authDBPath);

  const auth = await openTestAuthAdmin(authDBPath);

  const redirectURI = 'https://claude.ai/api/mcp/auth_callback';

  const claude = await auth.admin.clients.add('Claude', [redirectURI]);

  const daemonToken = randomBytes(16).toString('hex');

  writeFileSync(join(temporaryDirectory.path, 'cloud-token'), `${daemonToken}\n`);

  const headless = buildStubHeadlessTurns();

  const cloud = await startTestDaemon({
    prefix: 'atc-gateway-rpc-cloud-',
    options: () => ({
      adapter: buildMockAgentAdapter({ takesMessages: true, headless: headless.headless }),
      startProcess: headless.startProcess,
      principals: new Map([
        [claude.clientID, ['local']],
        ['service:ci', ['local']],
        ['service:reader', ['local']],
      ]),
      listen: {
        host: '127.0.0.1',
        port: 0,
        tokenFile: join(temporaryDirectory.path, 'cloud-token'),
      },
    }),
  });

  const prober = createDaemonClient(cloud.socketPath);

  registerTestCleanup(() => {
    prober.stop();
  });

  const hello = await prober.sendHello(cloud.build);

  const bindings = openTestBindingDatabase(join(temporaryDirectory.path, 'gateway.db'));
  const store = createGatewayStore(bindings);

  registerTestCleanup(() => {
    store.stop();
  });

  const cloudDaemon = buildMockRegistryDaemon({
    name: 'cloud',
    address: { host: '127.0.0.1', port: Number(cloud.daemon.listenPort) },
    daemonID: String(hello['daemonID']),
    token: daemonToken,
  });

  // A daemon on the current contract that predates headless sessions, so it lacks session.headless.
  const older = startStubLegacyDaemon(
    { hostname: '127.0.0.1', port: 0 },
    {
      replies: {
        'daemon.hello': {
          daemon: `atc/${CONTRACT_VERSION}+lq2x9a`,
          daemonID: 'd-older',
          features: ['events.read.from-start', 'daemon.hello.viewer'],
        },
        'session.get': { session: {} },
      },
    },
  );

  invariant(older.port !== null, 'the older stub daemon bound no TCP port');

  const olderDaemon = buildMockRegistryDaemon({
    name: 'older',
    address: { host: '127.0.0.1', port: older.port },
    daemonID: 'd-older',
    incarnation: 'd-older',
    token: daemonToken,
  });

  const gateway = openGatewayCaller({
    registry: {
      daemons: new Map([
        ['cloud', cloudDaemon],
        ['older', olderDaemon],
      ]),
      defaultDaemon: 'cloud',
    },
    build: 'atc-gateway/test',
    openChannel: (address) => createDaemonClient({ hostname: address.host, port: address.port }),
    bindings,
    onWarning: () => {},
    fanOutTimeoutMs: 1000,
  });

  registerTestCleanup(() => gateway.stop());

  const probe = Bun.serve({ port: 0, fetch: () => new Response() });
  const port = probe.port ?? 0;

  await probe.stop(true);

  const staticToken = `atcs_${randomBytes(24).toString('hex')}`;
  const readerToken = `atcs_${randomBytes(24).toString('hex')}`;
  const secret = mintServiceSecret();
  const requests: string[] = [];
  const security: string[] = [];
  const calls: Record<string, unknown>[] = [];
  const refusals: unknown[] = [];

  const failures = new Map<string, AtcError>();

  const recordingCaller = {
    ...gateway.caller,
    sendRequest: async (...args: Parameters<typeof gateway.caller.sendRequest>) => {
      const [method, params] = args;
      const failure = failures.get(method);

      if (failure !== undefined) {
        throw failure;
      }

      if (method === 'session.spawn' && params !== undefined) {
        calls.push({ ...params });
      }

      try {
        return await gateway.caller.sendRequest(...args);
      } catch (error) {
        refusals.push(error);
        throw error;
      }
    },
  };

  const server = await startMCPHTTPServer({
    caller: recordingCaller,
    router: createFleetRouter({ caller: recordingCaller, contract: FLEET_CONTRACT }),
    build: 'atc-gateway/test',
    rpc: true,
    rpcKeepAliveMs: 40,
    host: '127.0.0.1',
    port,
    publicURL: null,
    allowedHosts: [],
    trustForwardedFrom: [],
    dbPath: authDBPath,
    openAuthDatabase: openTestAuthDatabase,
    printRequest: (line) => {
      requests.push(line);
    },
    printSecurity: (line) => {
      security.push(line);
    },
    serviceTokens: {
      resource: `http://127.0.0.1:${port}/mcp`,
      clients: [
        {
          name: 'ci',
          scopes: GRANT_SCOPES,
          tokens: [staticToken],
          secretDigests: [secret.digest],
        },
        { name: 'reader', scopes: ['read'], tokens: [readerToken] },
      ],
    },
  });

  registerTestCleanup(() => server.stop());

  const authenticator = buildStubAuthenticator();

  const enrollmentToken = await auth.admin.passkeys.createEnrollmentToken();

  await runPasskeyEnrollment(server, enrollmentToken, authenticator);

  return {
    url: server.url,
    origin: server.origin,
    directory: temporaryDirectory.path,
    authenticator,
    claudeID: claude.clientID,
    redirectURI,
    staticToken,
    readerToken,
    secret: secret.secret,
    requests,
    security,
    calls,
    refusals,
    failures,
    store,
    headless,
    older,
    cloudID: String(hello['daemonID']),

    // A live terminal session that has reported its agent session id, as the gateway names it.
    spawnTerminal: async () => {
      const gatewayClient = connectGateway({ url: server.url, token: staticToken });

      const before = await gatewayClient.session.list({});

      await cloud.client.sendRequest('session.spawn', {
        cwd: temporaryDirectory.path,
        target: 'local',
        resume: `a-${randomBytes(8).toString('hex')}`,
      });

      const after = await gatewayClient.session.list({});

      const known = new Set(before.sessions.map((session) => session.id));

      const added = after.sessions.find((session) => !known.has(session.id));

      invariant(added);

      return added.id;
    },
    call: (procedure: string, input: unknown, headers: Record<string, string>) =>
      fetch(`${server.url}/rpc/${procedure}`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-atc-major': CONTRACT_VERSION.split('.')[0] ?? '',
          ...headers,
        },
        body: JSON.stringify({ json: input }),
      }),
    server,
  };
}

test('it answers daemons.list with the gateway build and contract and each daemon features', async () => {
  const ctx = await setupTest();

  const response = await ctx.call(
    'daemons/list',
    {},
    { authorization: `Bearer ${ctx.staticToken}` },
  );

  const body = await readJSONRecord(response);

  expect(body['json']).toStrictEqual({
    build: 'atc-gateway/test',
    contract: CONTRACT_VERSION,
    defaultDaemon: 'cloud',
    daemons: [
      {
        name: 'cloud',
        state: 'up',
        build: expect.toBeString(),
        daemonID: ctx.cloudID,
        features: expect.toBeArray(),
      },
      {
        name: 'older',
        state: 'up',
        build: `atc/${CONTRACT_VERSION}+lq2x9a`,
        daemonID: 'd-older',
        features: ['events.read.from-start', 'daemon.hello.viewer'],
      },
    ],
  });
});

test('it accepts a client_credentials access token as the service principal', async () => {
  const ctx = await setupTest();

  const issued = await fetch(`${ctx.url}/oauth2/token`, {
    method: 'POST',
    headers: {
      authorization: `Basic ${Buffer.from(`service:ci:${ctx.secret}`).toString('base64')}`,
    },
    body: new URLSearchParams({ grant_type: 'client_credentials' }),
  });

  const tokens = await readJSONRecord(issued);

  const spawned = await ctx.call(
    'session/spawn',
    { cwd: ctx.directory, idempotencyKey: 'cc-spawn' },
    { authorization: `Bearer ${String(tokens['access_token'])}` },
  );

  const body = await readJSONRecord(spawned);

  expect([spawned.status, body]).toStrictEqual([
    200,
    { json: { session: expect.objectContaining({ id: expect.toStartWith('cloud.') }) } },
  ]);
});

test('it accepts an OAuth access token as its client', async () => {
  const ctx = await setupTest();

  const granted = await runMCPTokenGrant(
    { url: ctx.url, origin: ctx.origin, authenticator: ctx.authenticator },
    {
      clientID: ctx.claudeID,
      redirectURI: ctx.redirectURI,
      scope: 'read',
      ticked: ['read'],
    },
  );

  const response = await ctx.call(
    'dirs/list',
    {},
    { authorization: `Bearer ${granted.accessToken}` },
  );

  expect(response.status).toBe(200);
});

test('it runs a static service token with the scopes of the token file and as its principal', async () => {
  const ctx = await setupTest();

  const spawned = await ctx.call(
    'session/spawn',
    { cwd: ctx.directory, idempotencyKey: 'ci-spawn' },
    { authorization: `Bearer ${ctx.readerToken}` },
  );

  const body = await readJSONRecord(spawned);

  expect(body['json']).toMatchObject({
    code: 'insufficient_scope',
    data: { required: ['spawn'] },
  });
});

test('it answers 401 and records a bearer event for a token in the query string only', async () => {
  const ctx = await setupTest();

  const response = await fetch(`${ctx.url}/rpc/dirs/list?access_token=${ctx.staticToken}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-atc-major': '7' },
    body: JSON.stringify({ json: {} }),
  });

  const logged = [...ctx.requests, ...ctx.security].join('\n');

  expect([
    response.status,
    logged.includes(ctx.staticToken),
    logged.includes('access_token'),
  ]).toStrictEqual([401, false, false]);

  expect(ctx.security.join('\n')).toContain('"route":"/rpc/dirs/list"');
});

test('it drops an effectRef the key binding restored from its cache', async () => {
  const ctx = await setupTest();

  const bearer = { authorization: `Bearer ${ctx.staticToken}` };

  await ctx.call('session/spawn', { cwd: ctx.directory, idempotencyKey: 'seed' }, bearer);

  const [seed] = ctx.calls;
  const replayed = { ...seed, idempotencyKey: 'lost-spawn' };

  ctx.store.claimBinding(
    buildMockKeyBindingClaim({
      principal: 'service:ci',
      operation: 'session.spawn',
      key: 'lost-spawn',
      daemon: 'cloud',
      daemonID: ctx.cloudID,
      retentionMs: 86_400_000,
      payloadHash: buildBindingPayloadHash(replayed),
    }),
    Date.now(),
  );

  ctx.store.claimFirstSend('service:ci', 'session.spawn', 'lost-spawn', Date.now());

  ctx.store.updateOutcome('service:ci', 'session.spawn', 'lost-spawn', {
    outcome: 'uncertain',
    now: Date.now(),
    effectRef: 's-lost',
  });

  const retried = await ctx.call(
    'session/spawn',
    { cwd: ctx.directory, idempotencyKey: 'lost-spawn' },
    bearer,
  );

  const body = await readJSONRecord(retried);

  expect(body['json']).toStrictEqual({
    defined: true,
    code: 'outcome_unknown',
    message: expect.toBeString(),
  });

  expect(ctx.refusals).toMatchObject([
    {
      code: 'outcome_unknown',
      data: { effectRef: expect.stringContaining('s-lost'), effectRefIsCached: true },
    },
  ]);
});

test('it spawns a headless session for a gateway client, which follows its turn to one turn.ended event', async () => {
  const ctx = await setupTest();

  const atc = connectGateway({ url: ctx.url, token: ctx.staticToken });

  const head = await atc.events.read({});

  const spawned = await atc.session.spawn({
    cwd: ctx.directory,
    mode: 'headless',
    prompt: 'review the diff',
    idempotencyKey: 'headless-spawn',
  });

  const run = await ctx.headless.waitForTurn(0);

  const session = spawned.session.id;

  const running = await atc.session.get({ session, turn: 1 });

  run.writeReading({
    kind: 'end',
    end: {
      kind: 'result',
      result: 'the diff looks right',
      output: null,
      usage: buildMockTurnUsage(),
    },
  });

  run.exit(0);

  await waitFor(async () => {
    const got = await atc.session.get({ session, turn: 1 });

    expect(got.turn?.state).toBe('ended');
  });

  const read = await atc.events.read({ cursor: head.cursor });

  const ended = read.events.filter((event) => event.kind === 'turn.ended');

  expect({
    turn: spawned.turn,
    prompt: run.request.prompt,
    running: running.turn,
    ended,
  }).toStrictEqual({
    turn: 1,
    prompt: 'review the diff',
    running: { number: 1, state: 'running', end: null },
    ended: [
      expect.objectContaining({
        session,
        turn: 1,
        end: expect.objectContaining({ kind: 'result', result: 'the diff looks right' }),
      }),
    ],
  });
});

test("it spawns a headless session as turn 1 through the gateway's MCP route and hands the agent its outputSchema", async () => {
  const ctx = await setupTest();

  const spawned = await sendMCPRequest(ctx.url, ctx.staticToken, 'tools/call', {
    name: 'atc_session_spawn',
    arguments: {
      cwd: ctx.directory,
      prompt: 'What is two plus two?',
      mode: 'headless',
      outputSchema: {
        type: 'object',
        properties: { answer: { type: 'number' } },
        required: ['answer'],
      },
    },
  });

  const run = await ctx.headless.waitForTurn(0);

  expect({
    turn: getRecord(spawned, 'structuredContent')['turn'],
    outputSchema: run.request.outputSchema,
  }).toStrictEqual({
    turn: 1,
    outputSchema: {
      type: 'object',
      properties: { answer: { type: 'number' } },
      required: ['answer'],
    },
  });
});

test("it reads the structured output of a headless session's ended first turn through the gateway's MCP route", async () => {
  const ctx = await setupTest();

  const spawned = await sendMCPRequest(ctx.url, ctx.staticToken, 'tools/call', {
    name: 'atc_session_spawn',
    arguments: {
      cwd: ctx.directory,
      prompt: 'What is two plus two?',
      mode: 'headless',
      outputSchema: {
        type: 'object',
        properties: { answer: { type: 'number' } },
        required: ['answer'],
      },
    },
  });

  const run = await ctx.headless.waitForTurn(0);

  run.writeReading({
    kind: 'end',
    end: { kind: 'result', result: '4', output: { answer: 4 }, usage: buildMockTurnUsage() },
  });

  run.exit(0);

  const session = getRecord(spawned, 'structuredContent')['id'];

  const got = await waitFor(async () => {
    const read = await sendMCPRequest(ctx.url, ctx.staticToken, 'tools/call', {
      name: 'atc_session_get',
      arguments: { session },
    });

    expect(read).toMatchObject({ structuredContent: { turn: { state: 'ended' } } });

    return read;
  });

  expect(getRecord(got, 'structuredContent')['turn']).toStrictEqual({
    number: 1,
    state: 'ended',
    end: expect.objectContaining({ kind: 'result', output: { answer: 4 } }),
  });
});

test("it refuses a read of a given turn on a daemon without headless sessions as feature_missing through the gateway's MCP route, and sends the daemon nothing", async () => {
  const ctx = await setupTest();

  const read = await sendMCPRequest(ctx.url, ctx.staticToken, 'tools/call', {
    name: 'atc_session_get',
    arguments: { session: 'older.d-older.s-old', turn: 1 },
  });

  expect({
    read,
    sent: ctx.older.requests
      .map((request) => request.method)
      .filter((method) => method !== 'daemon.hello'),
  }).toStrictEqual({
    read: expect.objectContaining({
      isError: true,
      structuredContent: { code: 'feature_missing' },
    }),
    sent: [],
  });
});

test("it ejects a terminal session through the gateway's MCP route, which runs the prompt headless as the answered turn", async () => {
  const ctx = await setupTest();
  const session = await ctx.spawnTerminal();

  const ejected = await sendMCPRequest(ctx.url, ctx.staticToken, 'tools/call', {
    name: 'atc_session_eject',
    arguments: { session, prompt: 'Finish the migration.' },
  });

  const answered = await sendMCPRequest(ctx.url, ctx.staticToken, 'tools/call', {
    name: 'atc_session_get',
    arguments: { session, turn: 1 },
  });

  const run = await ctx.headless.waitForTurn(0);

  run.writeReading({
    kind: 'end',
    end: { kind: 'result', result: 'migrated', output: null, usage: buildMockTurnUsage() },
  });

  run.exit(0);

  const ended = await waitFor(async () => {
    const read = await sendMCPRequest(ctx.url, ctx.staticToken, 'tools/call', {
      name: 'atc_session_get',
      arguments: { session, turn: 1 },
    });

    expect(read).toMatchObject({ structuredContent: { turn: { state: 'ended' } } });

    return read;
  });

  expect({
    ejected: getRecord(ejected, 'structuredContent'),
    answeredTurn: getRecord(getRecord(answered, 'structuredContent'), 'turn')['number'],
    prompt: run.request.prompt,
    mode: getRecord(getRecord(ended, 'structuredContent'), 'session')['mode'],
    turn: getRecord(ended, 'structuredContent')['turn'],
  }).toStrictEqual({
    ejected: { ejected: true, turn: 1 },
    answeredTurn: 1,
    prompt: 'Finish the migration.',
    mode: 'headless',
    turn: {
      number: 1,
      state: 'ended',
      end: expect.objectContaining({ kind: 'result', result: 'migrated' }),
    },
  });
});

test("it ejects a terminal session through the gateway's typed client, which answers the turn that runs the daemon's default instruction", async () => {
  const ctx = await setupTest();
  const session = await ctx.spawnTerminal();

  const atc = connectGateway({ url: ctx.url, token: ctx.staticToken });

  const ejected = await atc.session.eject({ session });
  const run = await ctx.headless.waitForTurn(0);

  expect({ ejected, prompt: run.request.prompt }).toStrictEqual({
    ejected: { turn: 1 },
    prompt: EJECT_DEFAULT_PROMPT,
  });
});

test("it refuses an eject through the gateway's /rpc route from a caller without the spawn scope, and keeps the terminal", async () => {
  const ctx = await setupTest();
  const session = await ctx.spawnTerminal();

  const refused = await ctx.call(
    'session/eject',
    { session },
    { authorization: `Bearer ${ctx.readerToken}` },
  );

  const body = await readJSONRecord(refused);

  const read = await sendMCPRequest(ctx.url, ctx.staticToken, 'tools/call', {
    name: 'atc_session_get',
    arguments: { session },
  });

  expect({
    refused: body['json'],
    mode: getRecord(getRecord(read, 'structuredContent'), 'session')['mode'],
    runs: ctx.headless.turns.length,
  }).toStrictEqual({
    refused: expect.objectContaining({
      code: 'insufficient_scope',
      data: { required: ['spawn'] },
    }),
    mode: 'pty',
    runs: 0,
  });
});

test("it refuses an eject with an empty prompt through the gateway's MCP route, and keeps the terminal", async () => {
  const ctx = await setupTest();
  const session = await ctx.spawnTerminal();

  const refused = await sendMCPRequest(ctx.url, ctx.staticToken, 'tools/call', {
    name: 'atc_session_eject',
    arguments: { session, prompt: '' },
  });

  const read = await sendMCPRequest(ctx.url, ctx.staticToken, 'tools/call', {
    name: 'atc_session_get',
    arguments: { session },
  });

  expect({
    refused,
    mode: getRecord(getRecord(read, 'structuredContent'), 'session')['mode'],
  }).toStrictEqual({
    refused: expect.objectContaining({
      isError: true,
      content: [
        {
          type: 'text',
          text: 'Input validation error: Invalid arguments for tool atc_session_eject: data/prompt must NOT have fewer than 1 characters',
        },
      ],
    }),
    mode: 'pty',
  });
});

test("it refuses an eject with an empty prompt through the gateway's /rpc route, and keeps the terminal", async () => {
  const ctx = await setupTest();
  const session = await ctx.spawnTerminal();

  const atc = connectGateway({ url: ctx.url, token: ctx.staticToken });
  const refused = atc.session.eject({ session, prompt: '' });

  await expect(refused).rejects.toMatchObject({ code: 'bad_args' });

  const read = await atc.session.get({ session });

  expect({ mode: read.session.mode, runs: ctx.headless.turns.length }).toStrictEqual({
    mode: 'pty',
    runs: 0,
  });
});

test('it answers a resent keyed submit through the gateway with the same turn, and queues no second run', async () => {
  const ctx = await setupTest();

  const atc = connectGateway({ url: ctx.url, token: ctx.staticToken });

  const spawned = await atc.session.spawn({
    cwd: ctx.directory,
    mode: 'headless',
    prompt: 'review the diff',
    idempotencyKey: 'keyed-spawn',
  });

  await ctx.headless.waitForTurn(0);

  const submit = {
    session: spawned.session.id,
    text: 'then fix what you find',
    idempotencyKey: 'keyed-submit',
  };

  const first = await atc.session.submit(submit);
  const resent = await atc.session.submit(submit);

  expect({ first, resent, runs: ctx.headless.turns.length }).toStrictEqual({
    first: { turn: 2 },
    resent: { turn: 2 },
    runs: 1,
  });
});

test('it resumes a stream from the cursor of the last event it saw, with no event lost or repeated', async () => {
  const ctx = await setupTest();

  const atc = connectGateway({ url: ctx.url, token: ctx.staticToken });

  const spawned = await atc.session.spawn({ cwd: ctx.directory, idempotencyKey: 'stream-spawn' });
  const head = await atc.events.read({});

  await atc.session.message({ session: spawned.session.id, text: 'one', idempotencyKey: 'm1' });
  await atc.session.message({ session: spawned.session.id, text: 'two', idempotencyKey: 'm2' });

  const first = await atc.events.stream({ cursor: head.cursor });

  const cursors: string[] = [];

  for await (const item of first) {
    if (item.kind === 'event') {
      cursors.push(item.event.cursor);
    }

    if (cursors.length === 2) {
      break;
    }
  }

  const [saved] = cursors;

  const resumed = await atc.events.stream({ cursor: saved });

  const afterSaved: string[] = [];

  for await (const item of resumed) {
    if (item.kind === 'event') {
      afterSaved.push(item.event.cursor);
    }

    if (afterSaved.length === 1) {
      break;
    }
  }

  expect(afterSaved).toStrictEqual(cursors.slice(1));
});

test('it never refuses the ninth stream of a client that drops and opens a stream ten times in a row', async () => {
  const ctx = await setupTest();

  const atc = connectGateway({ url: ctx.url, token: ctx.staticToken });

  const spawned = await atc.session.spawn({ cwd: ctx.directory, idempotencyKey: 'drop-spawn' });

  const results: string[] = [];

  for (let attempt = 0; attempt < 10; attempt += 1) {
    const head = await atc.events.read({});

    await atc.session.message({
      session: spawned.session.id,
      text: `message ${attempt}`,
      idempotencyKey: `drop-m${attempt}`,
    });

    const stream = await atc.events.stream({ cursor: head.cursor });

    for await (const item of stream) {
      results.push(item.kind);
      break;
    }
  }

  expect(results).toStrictEqual(Array.from({ length: 10 }, () => 'event'));
});

test('it refuses a foreign Host over HTTP before it reads the bearer', async () => {
  const ctx = await setupTest();

  const response = await ctx.call(
    'dirs/list',
    {},
    { authorization: `Bearer ${ctx.staticToken}`, host: 'evil.example' },
  );

  expect([
    response.status,
    ctx.security
      .filter((line) => line.includes('"route":"/rpc'))
      .map((line) => readSecurityEvent(line)['kind']),
  ]).toStrictEqual([403, ['bad_host']]);
});

test('it refuses a foreign Origin over HTTP before it reads the bearer', async () => {
  const ctx = await setupTest();

  const response = await ctx.call(
    'dirs/list',
    {},
    { authorization: `Bearer ${ctx.staticToken}`, origin: 'https://evil.example' },
  );

  expect([
    response.status,
    ctx.security
      .filter((line) => line.includes('"route":"/rpc'))
      .map((line) => readSecurityEvent(line)['kind']),
  ]).toStrictEqual([403, ['bad_origin']]);
});

test('it answers a missing bearer with the challenge /mcp sends and records a bearer event', async () => {
  const ctx = await setupTest();
  const response = await ctx.call('dirs/list', {}, {});

  expect([
    response.status,
    response.headers.get('www-authenticate'),
    ctx.security
      .filter((line) => line.includes('"route":"/rpc'))
      .map((line) => readSecurityEvent(line)),
  ]).toStrictEqual([
    401,
    `Bearer resource_metadata="${ctx.origin}/.well-known/oauth-protected-resource/mcp"`,
    [
      expect.objectContaining({
        kind: 'bearer',
        outcome: 'rejected',
        reason: 'missing',
        route: '/rpc/dirs/list',
      }),
    ],
  ]);
});

test.each([
  { title: 'is missing', major: null },
  { title: 'is another major', major: String(CONTRACT_MAJOR + 1) },
])(
  'it answers protocol_mismatch with the gateway major over HTTP when x-atc-major $title',
  async (row) => {
    const ctx = await setupTest();

    const response = await fetch(`${ctx.url}/rpc/dirs/list`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${ctx.staticToken}`,
        ...(row.major === null ? {} : { 'x-atc-major': row.major }),
      },
      body: JSON.stringify({ json: {} }),
    });

    const body = await readJSONRecord(response);

    expect(body['json']).toStrictEqual({
      defined: true,
      code: 'protocol_mismatch',
      message: expect.toBeString(),
      data: { gatewayMajor: CONTRACT_MAJOR },
    });
  },
);

test('it answers an error with its code, message and only the data a program may read', async () => {
  const ctx = await setupTest();

  const response = await ctx.call(
    'session/spawn',
    { cwd: ctx.directory, idempotencyKey: 'trim-spawn' },
    { authorization: `Bearer ${ctx.readerToken}` },
  );

  const body = await readJSONRecord(response);

  expect(body['json']).toStrictEqual({
    defined: true,
    code: 'insufficient_scope',
    message: expect.toBeString(),
    data: { required: ['spawn'] },
  });
});

test('it trims error data over HTTP to problem, effectRef and required', async () => {
  const ctx = await setupTest();

  ctx.failures.set(
    'dirs.list',
    new AtcError('outcome_unknown', 'the daemon never answered', {
      problem: 'host_asleep',
      effectRef: 'cloud.k3f9.s7-m4x2p',
      required: ['read'],
      daemon: 'cloud',
      path: '/secret/place',
    }),
  );

  const response = await ctx.call('dirs/list', {}, { authorization: `Bearer ${ctx.staticToken}` });
  const body = await readJSONRecord(response);

  expect(body['json']).toStrictEqual({
    defined: true,
    code: 'outcome_unknown',
    message: 'the daemon never answered',
    data: { problem: 'host_asleep', effectRef: 'cloud.k3f9.s7-m4x2p', required: ['read'] },
  });
});

test('it drops an effectRef marked as restored from the key binding over HTTP', async () => {
  const ctx = await setupTest();

  ctx.failures.set(
    'dirs.list',
    new AtcError('outcome_unknown', 'the daemon never answered', {
      effectRef: 'cloud.k3f9.s7-m4x2p',
      [CACHED_EFFECT_REF_MARK]: true,
      daemon: 'cloud',
    }),
  );

  const response = await ctx.call('dirs/list', {}, { authorization: `Bearer ${ctx.staticToken}` });
  const body = await readJSONRecord(response);

  expect(body['json']).toStrictEqual({
    defined: true,
    code: 'outcome_unknown',
    message: 'the daemon never answered',
  });
});

test('it logs the request line with the route and the procedure and never the query string', async () => {
  const ctx = await setupTest();

  await fetch(`${ctx.url}/rpc/dirs/list/extra-segment?access_token=${ctx.staticToken}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${ctx.staticToken}`,
      'x-atc-major': CONTRACT_VERSION.split('.')[0] ?? '',
    },
    body: JSON.stringify({ json: {} }),
  });

  await ctx.call('dirs/list', {}, { authorization: `Bearer ${ctx.staticToken}` });

  expect(ctx.requests.filter((line) => line.includes('/rpc'))).toStrictEqual([
    expect.stringMatching(/^POST \/rpc 404 \d+ms$/u),
    expect.stringMatching(/^POST \/rpc\/dirs\/list 200 \d+ms$/u),
  ]);
});

test('it sends keep-alive comments on a stream opened over HTTP', async () => {
  const ctx = await setupTest();

  const atc = connectGateway({ url: ctx.url, token: ctx.staticToken });

  const head = await atc.events.read({});

  const controller = new AbortController();

  registerTestCleanup(() => {
    controller.abort();
  });

  const response = await fetch(`${ctx.url}/rpc/events/stream`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${ctx.staticToken}`,
      'x-atc-major': CONTRACT_VERSION.split('.')[0] ?? '',
    },
    body: JSON.stringify({ json: { cursor: head.cursor } }),
    signal: controller.signal,
  });

  const read = await readEventStream(response, { comments: 2 });

  expect([response.status, read.comments]).toStrictEqual([200, 2]);
});
