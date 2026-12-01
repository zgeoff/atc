import { expect, test } from 'bun:test';
import { randomBytes } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { resolveGatewayCommand } from '@atc/core/test-utils/resolve-gateway-command';
import { buildMockAgentAdapter } from '@atc/plugin-api/test-utils/build-mock-agent-adapter';
import { createDaemonClient } from '@atc/protocol/client';
import { connectGateway } from '@atcx/client/gateway';
import { registerTestCleanup } from '@zgeoff/testing';
import { createTempDir } from '@zgeoff/testing/fs';
import invariant from 'tiny-invariant';
import { startCuttingStreamProxy } from '../src/test-utils/start-cutting-stream-proxy';
import { startTestDaemon } from '../src/test-utils/start-test-daemon';

async function setupTest() {
  const temporaryDirectory = createTempDir('atc-gateway-rpc-');
  const directory = temporaryDirectory.path;
  const daemonToken = randomBytes(16).toString('hex');
  const fullToken = `atcs_${randomBytes(24).toString('hex')}`;
  const limitedToken = `atcs_${randomBytes(24).toString('hex')}`;

  writeFileSync(join(directory, 'daemon-token'), `${daemonToken}\n`);

  const daemon = await startTestDaemon({
    prefix: 'atc-gateway-rpc-daemon-',
    options: () => ({
      adapter: buildMockAgentAdapter({ takesMessages: true }),
      principals: new Map([
        ['service:ci', ['local']],
        ['service:limited', ['local']],
      ]),
      listen: { host: '127.0.0.1', port: 0, tokenFile: join(directory, 'daemon-token') },
    }),
  });

  const prober = createDaemonClient(daemon.socketPath);

  registerTestCleanup(() => {
    prober.stop();
  });

  const hello = await prober.sendHello(daemon.build);

  writeFileSync(
    join(directory, 'registry.json'),
    JSON.stringify({
      daemons: {
        cloud: {
          address: `127.0.0.1:${daemon.daemon.listenPort}`,
          daemonID: String(hello['daemonID']),
        },
      },
      defaultDaemon: 'cloud',
    }),
  );

  writeFileSync(
    join(directory, 'service-tokens.json'),
    JSON.stringify({
      resource: 'https://atc.example.com/mcp',
      clients: {
        ci: { scopes: ['read', 'message', 'spawn', 'kill'], tokens: [fullToken] },
        limited: { scopes: ['read', 'message', 'spawn'], tokens: [limitedToken] },
      },
    }),
    { mode: 0o600 },
  );

  const gateway = Bun.spawn(
    [
      ...resolveGatewayCommand(process.env['ATC_GATEWAY_BIN']),
      '--state-dir',
      'state',
      'serve',
      '--public-url',
      'https://atc.example.com',
      '--registry',
      'registry.json',
      '--port',
      '0',
      '--service-token-file',
      'service-tokens.json',
    ],
    {
      cwd: directory,
      env: {
        PATH: process.env['PATH'] ?? '',
        HOME: join(directory, 'home'),
        BUN_RUNTIME_TRANSPILER_CACHE_PATH: '0',
        ATC_GATEWAY_TOKEN_CLOUD: daemonToken,
      },
      stdout: 'pipe',
      stderr: 'pipe',
    },
  );

  registerTestCleanup(() => {
    gateway.kill();

    return gateway.exited;
  });

  const reader = gateway.stdout.getReader();

  const chunk = await reader.read();

  reader.releaseLock();

  const serving = new TextDecoder().decode(chunk.value);

  const port = /listening on http:\/\/127\.0\.0\.1:(?<port>\d+)\n$/u.exec(serving)?.groups?.[
    'port'
  ];

  invariant(port !== undefined, `no bound port in the serving line: ${serving}`);

  return { directory, url: `http://127.0.0.1:${port}`, fullToken, limitedToken };
}

test('it reconnects a cut stream with its last event id and a new token, and loses and repeats no event', async () => {
  const ctx = await setupTest();

  const plain = connectGateway({ url: ctx.url, token: ctx.fullToken });

  const spawned = await plain.session.spawn({ cwd: ctx.directory, idempotencyKey: 'cut-spawn' });
  const head = await plain.events.read({});

  await plain.session.message({ session: spawned.session.id, text: 'one', idempotencyKey: 'c1' });
  await plain.session.message({ session: spawned.session.id, text: 'two', idempotencyKey: 'c2' });
  await plain.session.message({ session: spawned.session.id, text: 'three', idempotencyKey: 'c3' });

  const truth = await plain.events.read({ cursor: head.cursor, limit: 200 });

  const expected = truth.events.map((event) => event.cursor);
  const proxy = startCuttingStreamProxy(ctx.url);

  registerTestCleanup(() => proxy.stop());

  let tokenCalls = 0;

  const atc = connectGateway({
    url: proxy.url,
    token: () => {
      tokenCalls += 1;

      return ctx.fullToken;
    },
  });

  const stream = await atc.events.stream({ cursor: head.cursor });

  const items = [];

  for await (const item of stream) {
    items.push(item);

    if (items.filter((collected) => collected.kind === 'event').length === expected.length) {
      break;
    }
  }

  const seen = items.filter((item) => item.kind === 'event').map((item) => item.event.cursor);

  expect(seen).toStrictEqual(expected);
  expect(proxy.streamRequests).toStrictEqual([null, seen[0] ?? null]);
  expect(tokenCalls).toBe(2);
});
