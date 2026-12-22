import { expect, onTestFinished, test } from 'bun:test';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { createConnection } from 'node:net';
import { dirname, join } from 'node:path';
import { LOCAL_TARGET, buildDaemonStatePaths, collectTargets } from '@atc/config';
import { buildStubClock } from '@atc/core/test-utils/build-stub-clock';
import { getRecord } from '@atc/core/test-utils/get-record';
import { claimDaemonLock } from '@atc/lifecycle';
import { buildMockAgentAdapter } from '@atc/plugin-api/test-utils/build-mock-agent-adapter';
import { buildPeerRequestLine } from '@atc/protocol/test-utils/build-peer-request-line';
import type { DaemonEvent } from '@atcx/contract';
import { toAgentSessionID } from '@atcx/contract';
import { ignoreRejection } from '@zgeoff/std';
import { registerTestCleanup, waitFor } from '@zgeoff/testing';
import { createTempDir } from '@zgeoff/testing/fs';
import { startDaemon } from '../start-daemon';
import { buildStubTargets } from '../test-utils/build-stub-targets';
import { buildTestLogSpec } from '../test-utils/build-test-log-spec';
import { buildTestStoreOptions } from '../test-utils/build-test-store-options';
import { startTestDaemon } from '../test-utils/start-test-daemon';
import { startTCPListener } from './start-tcp-listener';
import type { TCPListener } from './start-tcp-listener';

function setupTest() {
  const temporaryDirectory = createTempDir('atc-daemon-tcp-');
  const clock = buildStubClock(0);
  const logs: string[] = [];

  return {
    directory: temporaryDirectory.path,
    socketPath: join(temporaryDirectory.path, 'daemon.sock'),
    reporterSocketPath: join(temporaryDirectory.path, 'reporter.sock'),
    dbPath: join(temporaryDirectory.path, 'state.db'),
    statusPath: join(temporaryDirectory.path, 'status.json'),
    tokenFile: join(temporaryDirectory.path, 'gateway-token'),
    clock,
    logs,

    // The listener alone, over a connection that checks each line it receives as a token.
    startListener: (
      overrides: Partial<Parameters<typeof startTCPListener>[0]> = {},
    ): TCPListener => {
      const listener = startTCPListener({
        host: '127.0.0.1',
        port: 0,
        tokens: ['a'.repeat(32)],
        failureDelayMs: 600,
        maxDelayedHandshakes: 64,
        refusalLogIntervalMs: 60_000,
        maxRefusalWindows: 16,
        clock,
        log: (line) => {
          logs.push(line);
        },
        openConnection: (socket, peer) => ({
          tokenFingerprint: null,
          dispose: () => {},
          sendEvent: () => {},
          sendOutput: () => {},
          decodeChunk: (buf) => Buffer.from(buf).toString(),
          applyChunk: (chunk) => {
            ignoreRejection(
              (async () => {
                await peer.verifyHandshake(chunk.trim());

                socket.end();
              })(),
              'a refused handshake closes the socket itself',
            );
          },
          drain: () => {},
          endInput: () => {},
        }),
        closeConnection: () => {},
        ...overrides,
      });

      registerTestCleanup(() => {
        listener.stop();
      });

      return listener;
    },

    // One connection that presents a wrong token, resolved once the listener closes it.
    refuse: async (port: number, localAddress?: string): Promise<void> => {
      const closed = Promise.withResolvers<void>();

      const peer = createConnection({ host: '127.0.0.1', port, localAddress })
        .on('error', closed.reject)
        .on('close', () => {
          closed.resolve();
        })
        .end(`${'b'.repeat(40)}\n`);

      registerTestCleanup(() => {
        peer.destroy();
      });

      await closed.promise;
    },
  };
}

test('it answers a TCP handshake that carries a token from the token file', async () => {
  const daemon = await startTestDaemon({
    options: (paths) => {
      writeFileSync(join(paths.directory, 'gateway-token'), `${'a'.repeat(32)}\n`);

      return {
        adapter: buildMockAgentAdapter(),
        principals: new Map(),
        listen: { host: '127.0.0.1', port: 0, tokenFile: join(paths.directory, 'gateway-token') },
      };
    },
  });

  const client = await daemon.openTCPClient();
  const hello = await client.sendHello('atc/test-gateway', { token: 'a'.repeat(32) });

  expect(hello).toMatchObject({
    daemon: 'atc/test-build',
    idempotency: { completedRetentionMs: 86_400_000 },
  });
});

test('it refuses a TCP handshake without a token and closes the connection', async () => {
  const daemon = await startTestDaemon({
    options: (paths) => {
      writeFileSync(join(paths.directory, 'gateway-token'), `${'a'.repeat(32)}\n`);

      return {
        adapter: buildMockAgentAdapter(),
        principals: new Map(),
        listen: { host: '127.0.0.1', port: 0, tokenFile: join(paths.directory, 'gateway-token') },
      };
    },
  });

  const client = await daemon.openTCPClient();

  const closed = Promise.withResolvers<void>();

  client.onClose = () => {
    closed.resolve();
  };

  const hello = client.sendHello('atc/test-gateway');

  await expect(hello).rejects.toMatchObject({ code: 'unauthorized' });

  await closed.promise;
});

test('it refuses a TCP handshake with a wrong token and closes the connection', async () => {
  const daemon = await startTestDaemon({
    options: (paths) => {
      writeFileSync(join(paths.directory, 'gateway-token'), `${'a'.repeat(32)}\n`);

      return {
        adapter: buildMockAgentAdapter(),
        principals: new Map(),
        listen: { host: '127.0.0.1', port: 0, tokenFile: join(paths.directory, 'gateway-token') },
      };
    },
  });

  const client = await daemon.openTCPClient();

  const closed = Promise.withResolvers<void>();

  client.onClose = () => {
    closed.resolve();
  };

  const hello = client.sendHello('atc/test-gateway', { token: 'b'.repeat(40) });

  await expect(hello).rejects.toMatchObject({ code: 'unauthorized' });

  await closed.promise;
});

test('it closes a TCP connection that sends a request before the handshake without answering it', async () => {
  const daemon = await startTestDaemon({
    options: (paths) => {
      writeFileSync(join(paths.directory, 'gateway-token'), `${'a'.repeat(32)}\n`);

      return {
        adapter: buildMockAgentAdapter(),
        principals: new Map(),
        listen: { host: '127.0.0.1', port: 0, tokenFile: join(paths.directory, 'gateway-token') },
      };
    },
  });

  const client = await daemon.openTCPClient();

  await expect(client.sendRequest('session.list', {}, 'gw')).rejects.toMatchObject({
    code: 'internal',
    message: 'connection closed',
  });
});

test.each([
  ['the first', 'a'.repeat(32)],
  ['the second', 'b'.repeat(40)],
])('it accepts a handshake with %s token of a two-token file', async (_which, token) => {
  const daemon = await startTestDaemon({
    options: (paths) => {
      writeFileSync(
        join(paths.directory, 'gateway-token'),
        `${'a'.repeat(32)}\n${'b'.repeat(40)}\n`,
      );

      return {
        adapter: buildMockAgentAdapter(),
        principals: new Map(),
        listen: { host: '127.0.0.1', port: 0, tokenFile: join(paths.directory, 'gateway-token') },
      };
    },
  });

  const client = await daemon.openTCPClient();
  const hello = await client.sendHello('atc/test-gateway', { token });

  expect(hello).toContainKey('daemonID');
});

test('it serves a TCP request that acts as a listed principal', async () => {
  const daemon = await startTestDaemon({
    options: (paths) => {
      writeFileSync(join(paths.directory, 'gateway-token'), `${'a'.repeat(32)}\n`);

      return {
        adapter: buildMockAgentAdapter(),
        principals: new Map([['gw', ['local']]]),
        listen: { host: '127.0.0.1', port: 0, tokenFile: join(paths.directory, 'gateway-token') },
      };
    },
  });

  const spawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    resume: 'a-1',
  });

  const client = await daemon.openTCPClient();

  await client.sendHello('atc/test-gateway', { token: 'a'.repeat(32) });

  const listed = await client.sendRequest('session.list', {}, 'gw');

  expect(listed).toStrictEqual({
    sessions: [expect.objectContaining({ id: getRecord(spawned, 'session')['id'] })],
  });
});

test('it refuses a principal a resume of an agent session that another principal holds', async () => {
  const daemon = await startTestDaemon({
    options: () => ({
      adapter: buildMockAgentAdapter({ takesSessionID: true, canResume: () => true }),
      defaultTarget: 'local',
      principals: new Map([['audit', ['local']]]),
    }),
  });

  await daemon.client.sendRequest('session.spawn', { cwd: daemon.directory, resume: 'a-1' });

  const spawned = daemon.client.sendRequest(
    'session.spawn',
    { cwd: daemon.directory, resume: 'a-1' },
    'audit',
  );

  await expect(spawned).rejects.toMatchObject({ code: 'unauthorized' });
});

test('it refuses a principal a resume of an agent session that its own session moved to', async () => {
  const daemon = await startTestDaemon({
    options: () => ({
      adapter: buildMockAgentAdapter({
        takesSessionID: true,
        canResume: () => true,
        planHookEvents: () => ({
          events: [{ kind: 'started', agentSessionID: toAgentSessionID('a-1') }],
        }),
      }),
      defaultTarget: 'local',
      principals: new Map([['audit', ['local']]]),
    }),
  });

  const own = await daemon.client.sendRequest('session.spawn', { cwd: daemon.directory }, 'audit');

  const id = String(getRecord(own, 'session')['id']);

  await daemon.sendHookLines({ atcId: id, event: 'SessionStart', payload: {} });

  await waitFor(async () => {
    const read = await daemon.client.sendRequest('session.get', { session: id });

    expect(read).toMatchObject({ session: { agentSessionID: 'a-1' } });
  });

  const resumed = daemon.client.sendRequest(
    'session.spawn',
    { cwd: daemon.directory, resume: 'a-1' },
    'audit',
  );

  await expect(resumed).rejects.toMatchObject({ code: 'unauthorized' });
});

test.each([
  ['in the picker it starts in', true],
  ['after a plain start', false],
])(
  'it gives a principal no full log of a conversation the agent picks up %s',
  async (_label, resume) => {
    const daemon = await startTestDaemon({
      options: (paths) => ({
        adapter: buildMockAgentAdapter({
          logFiles: buildTestLogSpec(join(paths.directory, 'agent-home')),
          planHookEvents: () => ({
            events: [{ kind: 'started', agentSessionID: toAgentSessionID('a-1') }],
          }),
        }),
        defaultTarget: 'local',
        principals: new Map([['ledger', ['local']]]),
      }),
    });

    const folder = join(daemon.directory, 'agent-home', 'projects', 'p1');
    const line = JSON.stringify({ text: 'the totals' });

    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, 'a-1.jsonl'), `${line}\n`);

    const spawned = await daemon.client.sendRequest(
      'session.spawn',
      { cwd: daemon.directory, resume },
      'ledger',
    );

    const id = String(getRecord(spawned, 'session')['id']);

    await daemon.sendHookLines({ atcId: id, event: 'SessionStart', payload: {} });

    await waitFor(async () => {
      const read = await daemon.client.sendRequest('session.get', { session: id });

      expect(read).toMatchObject({ session: { agentSessionID: 'a-1' } });
    });

    const read = await daemon.client.sendRequest(
      'session.readFull',
      { session: id, limit: 50 },
      'ledger',
    );

    expect(read).toMatchObject({ rows: [] });
  },
);

test('it gives a principal no full log of a picked conversation that the agent copies into the launch id', async () => {
  const launched: string[] = [];

  const daemon = await startTestDaemon({
    options: (paths) => ({
      adapter: buildMockAgentAdapter({
        takesSessionID: true,
        logFiles: buildTestLogSpec(join(paths.directory, 'agent-home')),
        planSpawn: (options) => {
          launched.push(String(options.launchSessionID));

          return { bin: 'sleep', args: ['30'] };
        },
      }),
      defaultTarget: 'local',
      principals: new Map([['ledger', ['local']]]),
    }),
  });

  const spawned = await daemon.client.sendRequest(
    'session.spawn',
    { cwd: daemon.directory, resume: true },
    'ledger',
  );

  const folder = join(daemon.directory, 'agent-home', 'projects', 'p1');
  const line = JSON.stringify({ text: 'the totals' });

  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, `${launched[0]}.jsonl`), `${line}\n`);

  const read = await daemon.client.sendRequest(
    'session.readFull',
    { session: getRecord(spawned, 'session')['id'], limit: 50 },
    'ledger',
  );

  expect(read).toMatchObject({ rows: [] });
});

test('it gives a principal the full log of a conversation the agent began', async () => {
  const daemon = await startTestDaemon({
    options: (paths) => ({
      adapter: buildMockAgentAdapter({
        logFiles: buildTestLogSpec(join(paths.directory, 'agent-home')),
        planHookEvents: () => ({
          events: [
            { kind: 'started', agentSessionID: toAgentSessionID('a-1'), isNewConversation: true },
          ],
        }),
      }),
      defaultTarget: 'local',
      principals: new Map([['ledger', ['local']]]),
    }),
  });

  const folder = join(daemon.directory, 'agent-home', 'projects', 'p1');
  const line = JSON.stringify({ text: 'the totals' });

  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, 'a-1.jsonl'), `${line}\n`);

  const spawned = await daemon.client.sendRequest(
    'session.spawn',
    { cwd: daemon.directory },
    'ledger',
  );

  const id = String(getRecord(spawned, 'session')['id']);

  await daemon.sendHookLines({ atcId: id, event: 'SessionStart', payload: {} });

  await waitFor(async () => {
    const read = await daemon.client.sendRequest(
      'session.readFull',
      { session: id, limit: 50 },
      'ledger',
    );

    expect(read).toMatchObject({ rows: [{ blocks: [{ text: 'the totals' }] }] });
  });
});

test('it lets a principal resume the agent session atc started for it, and read its full log', async () => {
  const launched: string[] = [];

  const daemon = await startTestDaemon({
    options: (paths) => ({
      adapter: buildMockAgentAdapter({
        takesSessionID: true,
        canResume: () => true,
        logFiles: buildTestLogSpec(join(paths.directory, 'agent-home')),
        planSpawn: (options) => {
          launched.push(String(options.launchSessionID));

          return { bin: 'sleep', args: ['30'] };
        },
      }),
      defaultTarget: 'local',
      principals: new Map([['ledger', ['local']]]),
    }),
  });

  await daemon.client.sendRequest('session.spawn', { cwd: daemon.directory }, 'ledger');

  const folder = join(daemon.directory, 'agent-home', 'projects', 'p1');
  const line = JSON.stringify({ text: 'the totals' });

  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, `${launched[0]}.jsonl`), `${line}\n`);

  const resumed = await daemon.client.sendRequest(
    'session.spawn',
    { cwd: daemon.directory, resume: launched[0] },
    'ledger',
  );

  const read = await daemon.client.sendRequest(
    'session.readFull',
    { session: getRecord(resumed, 'session')['id'], limit: 50 },
    'ledger',
  );

  expect(read).toMatchObject({ rows: [{ blocks: [{ text: 'the totals' }] }] });
});

test('it refuses a TCP request that carries no principal to act as', async () => {
  const daemon = await startTestDaemon({
    options: (paths) => {
      writeFileSync(join(paths.directory, 'gateway-token'), `${'a'.repeat(32)}\n`);

      return {
        adapter: buildMockAgentAdapter(),
        principals: new Map([['gw', ['local']]]),
        listen: { host: '127.0.0.1', port: 0, tokenFile: join(paths.directory, 'gateway-token') },
      };
    },
  });

  const client = await daemon.openTCPClient();

  await client.sendHello('atc/test-gateway', { token: 'a'.repeat(32) });

  await expect(client.sendRequest('session.list', {})).rejects.toMatchObject({
    code: 'unauthorized',
  });
});

test.each([['daemon.quit'], ['fleet.restore']])(
  'it refuses %s over TCP as owner-only',
  async (method) => {
    const daemon = await startTestDaemon({
      options: (paths) => {
        writeFileSync(join(paths.directory, 'gateway-token'), `${'a'.repeat(32)}\n`);

        return {
          adapter: buildMockAgentAdapter(),
          principals: new Map([['gw', ['local']]]),
          listen: { host: '127.0.0.1', port: 0, tokenFile: join(paths.directory, 'gateway-token') },
        };
      },
    });

    const client = await daemon.openTCPClient();

    await client.sendHello('atc/test-gateway', { token: 'a'.repeat(32) });

    await expect(client.sendRequest(method, {}, 'gw')).rejects.toMatchObject({
      code: 'unauthorized',
      message: `${method} is open to the daemon's owner only`,
    });
  },
);

test.each([['daemon.quit'], ['fleet.restore']])(
  'it keeps serving the owner after it refuses %s over TCP',
  async (method) => {
    const daemon = await startTestDaemon({
      options: (paths) => {
        writeFileSync(join(paths.directory, 'gateway-token'), `${'a'.repeat(32)}\n`);

        return {
          adapter: buildMockAgentAdapter(),
          principals: new Map([['gw', ['local']]]),
          listen: { host: '127.0.0.1', port: 0, tokenFile: join(paths.directory, 'gateway-token') },
        };
      },
    });

    const client = await daemon.openTCPClient();

    await client.sendHello('atc/test-gateway', { token: 'a'.repeat(32) });

    const refused = client.sendRequest(method, {}, 'gw');

    await Promise.allSettled([refused]);

    const pinged = await daemon.client.sendRequest('daemon.ping', {});

    await expect(refused).rejects.toMatchObject({
      code: 'unauthorized',
      message: `${method} is open to the daemon's owner only`,
    });

    expect(pinged).toStrictEqual({});
  },
);

test('it refuses a TCP request as a principal the principals key does not list', async () => {
  const daemon = await startTestDaemon({
    options: (paths) => {
      writeFileSync(join(paths.directory, 'gateway-token'), `${'a'.repeat(32)}\n`);

      return {
        adapter: buildMockAgentAdapter(),
        principals: new Map([['gw', ['local']]]),
        listen: { host: '127.0.0.1', port: 0, tokenFile: join(paths.directory, 'gateway-token') },
      };
    },
  });

  const client = await daemon.openTCPClient();

  await client.sendHello('atc/test-gateway', { token: 'a'.repeat(32) });

  await expect(client.sendRequest('session.list', {}, 'other')).rejects.toMatchObject({
    code: 'unauthorized',
    message: "principal 'other' is not listed in principals",
  });
});

test('it refuses every TCP principal when the config has no principals key', async () => {
  const daemon = await startTestDaemon({
    options: (paths) => {
      writeFileSync(join(paths.directory, 'gateway-token'), `${'a'.repeat(32)}\n`);

      return {
        adapter: buildMockAgentAdapter(),
        principals: null,
        listen: { host: '127.0.0.1', port: 0, tokenFile: join(paths.directory, 'gateway-token') },
      };
    },
  });

  await daemon.client.sendRequest('session.spawn', { cwd: daemon.directory, resume: 'a-1' });

  const client = await daemon.openTCPClient();

  await client.sendHello('atc/test-gateway', { token: 'a'.repeat(32) });

  await expect(client.sendRequest('session.list', {}, 'gw')).rejects.toMatchObject({
    code: 'unauthorized',
    message: "principal 'gw' is not listed in principals",
  });
});

test('it refuses a TCP handshake whose principal the principals key does not list', async () => {
  const daemon = await startTestDaemon({
    options: (paths) => {
      writeFileSync(join(paths.directory, 'gateway-token'), `${'a'.repeat(32)}\n`);

      return {
        adapter: buildMockAgentAdapter(),
        principals: new Map([['gw', ['local']]]),
        listen: { host: '127.0.0.1', port: 0, tokenFile: join(paths.directory, 'gateway-token') },
      };
    },
  });

  const client = await daemon.openTCPClient();

  const closed = Promise.withResolvers<void>();

  client.onClose = () => {
    closed.resolve();
  };

  const hello = client.sendRequest('daemon.hello', {
    client: 'atc/test-gateway',
    principal: 'other',
    auth: { scheme: 'bearer', token: 'a'.repeat(32) },
  });

  await expect(hello).rejects.toMatchObject({ code: 'unauthorized' });

  await closed.promise;
});

test('it lists none of the sessions outside the targets of a TCP principal', async () => {
  const daemon = await startTestDaemon({
    options: (paths) => {
      writeFileSync(join(paths.directory, 'gateway-token'), `${'a'.repeat(32)}\n`);

      return {
        adapter: buildMockAgentAdapter(),
        principals: new Map([['gw', []]]),
        listen: { host: '127.0.0.1', port: 0, tokenFile: join(paths.directory, 'gateway-token') },
      };
    },
  });

  await daemon.client.sendRequest('session.spawn', { cwd: daemon.directory, resume: 'a-1' });

  const client = await daemon.openTCPClient();

  await client.sendHello('atc/test-gateway', { token: 'a'.repeat(32) });

  const listed = await client.sendRequest('session.list', {}, 'gw');

  expect(listed).toStrictEqual({ sessions: [] });
});

test('it answers a TCP principal reading a session outside its targets as for a missing session', async () => {
  const daemon = await startTestDaemon({
    options: (paths) => {
      writeFileSync(join(paths.directory, 'gateway-token'), `${'a'.repeat(32)}\n`);

      return {
        adapter: buildMockAgentAdapter(),
        principals: new Map([['gw', []]]),
        listen: { host: '127.0.0.1', port: 0, tokenFile: join(paths.directory, 'gateway-token') },
      };
    },
  });

  const spawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    resume: 'a-1',
  });

  const id = String(getRecord(spawned, 'session')['id']);

  const client = await daemon.openTCPClient();

  await client.sendHello('atc/test-gateway', { token: 'a'.repeat(32) });

  await expect(client.sendRequest('session.get', { session: id }, 'gw')).rejects.toMatchObject({
    code: 'no_such_session',
    message: `no session '${id}'`,
  });
});

test('it answers a TCP principal killing a session outside its targets as for a missing session', async () => {
  const daemon = await startTestDaemon({
    options: (paths) => {
      writeFileSync(join(paths.directory, 'gateway-token'), `${'a'.repeat(32)}\n`);

      return {
        adapter: buildMockAgentAdapter(),
        principals: new Map([['gw', []]]),
        listen: { host: '127.0.0.1', port: 0, tokenFile: join(paths.directory, 'gateway-token') },
      };
    },
  });

  const spawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    resume: 'a-1',
  });

  const id = String(getRecord(spawned, 'session')['id']);

  const client = await daemon.openTCPClient();

  await client.sendHello('atc/test-gateway', { token: 'a'.repeat(32) });

  await expect(client.sendRequest('session.kill', { session: id }, 'gw')).rejects.toMatchObject({
    code: 'no_such_session',
    message: `no session '${id}'`,
  });
});

test('it keeps a session that a TCP principal outside its targets tried to kill', async () => {
  const daemon = await startTestDaemon({
    options: (paths) => {
      writeFileSync(join(paths.directory, 'gateway-token'), `${'a'.repeat(32)}\n`);

      return {
        adapter: buildMockAgentAdapter(),
        principals: new Map([['gw', []]]),
        listen: { host: '127.0.0.1', port: 0, tokenFile: join(paths.directory, 'gateway-token') },
      };
    },
  });

  const spawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    resume: 'a-1',
  });

  const id = String(getRecord(spawned, 'session')['id']);

  const client = await daemon.openTCPClient();

  await client.sendHello('atc/test-gateway', { token: 'a'.repeat(32) });

  const killed = client.sendRequest('session.kill', { session: id }, 'gw');

  await Promise.allSettled([killed]);

  const listed = await daemon.client.sendRequest('session.list', {});

  await expect(killed).rejects.toMatchObject({
    code: 'no_such_session',
    message: `no session '${id}'`,
  });

  expect(listed).toStrictEqual({ sessions: [expect.objectContaining({ id, alive: true })] });
});

test('it lists for a TCP principal only the sessions on the targets it may use', async () => {
  const daemon = await startTestDaemon({
    options: (paths) => {
      writeFileSync(join(paths.directory, 'gateway-token'), `${'a'.repeat(32)}\n`);

      const targets = collectTargets(
        { local: { provider: 'local-pty' }, box: { provider: 'local-pty', size: 2 } },
        undefined,
      );

      return {
        adapter: buildMockAgentAdapter(),
        principals: new Map([['gw', ['local']]]),
        listen: { host: '127.0.0.1', port: 0, tokenFile: join(paths.directory, 'gateway-token') },
        targets: buildStubTargets(targets.targets, { spawned: [] }),
        defaultTarget: targets.defaultTarget,
        targetErrors: targets.errors,
      };
    },
  });

  const onLocal = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    resume: 'a-1',
    target: 'local',
  });

  await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    resume: 'a-2',
    target: 'box',
  });

  const client = await daemon.openTCPClient();

  await client.sendHello('atc/test-gateway', { token: 'a'.repeat(32) });

  const listed = await client.sendRequest('session.list', {}, 'gw');

  expect(listed).toStrictEqual({
    sessions: [expect.objectContaining({ id: getRecord(onLocal, 'session')['id'] })],
  });
});

test('it reads for a TCP principal a session on a target it may use', async () => {
  const daemon = await startTestDaemon({
    options: (paths) => {
      writeFileSync(join(paths.directory, 'gateway-token'), `${'a'.repeat(32)}\n`);

      const targets = collectTargets(
        { local: { provider: 'local-pty' }, box: { provider: 'local-pty', size: 2 } },
        undefined,
      );

      return {
        adapter: buildMockAgentAdapter(),
        principals: new Map([['gw', ['local']]]),
        listen: { host: '127.0.0.1', port: 0, tokenFile: join(paths.directory, 'gateway-token') },
        targets: buildStubTargets(targets.targets, { spawned: [] }),
        defaultTarget: targets.defaultTarget,
        targetErrors: targets.errors,
      };
    },
  });

  const spawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    resume: 'a-1',
    target: 'local',
  });

  const id = getRecord(spawned, 'session')['id'];

  const client = await daemon.openTCPClient();

  await client.sendHello('atc/test-gateway', { token: 'a'.repeat(32) });

  const got = await client.sendRequest('session.get', { session: id }, 'gw');

  expect(got).toMatchObject({ session: { id } });
});

test('it answers a TCP principal reading a session on a target it may not use as for a missing session', async () => {
  const daemon = await startTestDaemon({
    options: (paths) => {
      writeFileSync(join(paths.directory, 'gateway-token'), `${'a'.repeat(32)}\n`);

      const targets = collectTargets(
        { local: { provider: 'local-pty' }, box: { provider: 'local-pty', size: 2 } },
        undefined,
      );

      return {
        adapter: buildMockAgentAdapter(),
        principals: new Map([['gw', ['local']]]),
        listen: { host: '127.0.0.1', port: 0, tokenFile: join(paths.directory, 'gateway-token') },
        targets: buildStubTargets(targets.targets, { spawned: [] }),
        defaultTarget: targets.defaultTarget,
        targetErrors: targets.errors,
      };
    },
  });

  const spawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    resume: 'a-1',
    target: 'box',
  });

  const id = String(getRecord(spawned, 'session')['id']);

  const client = await daemon.openTCPClient();

  await client.sendHello('atc/test-gateway', { token: 'a'.repeat(32) });

  await expect(client.sendRequest('session.get', { session: id }, 'gw')).rejects.toMatchObject({
    code: 'no_such_session',
    message: `no session '${id}'`,
  });
});

test('it pushes a TCP connection no event of a session it did not act on', async () => {
  const daemon = await startTestDaemon({
    options: (paths) => {
      writeFileSync(join(paths.directory, 'gateway-token'), `${'a'.repeat(32)}\n`);

      return {
        adapter: buildMockAgentAdapter(),
        principals: new Map([['gw', ['local']]]),
        listen: { host: '127.0.0.1', port: 0, tokenFile: join(paths.directory, 'gateway-token') },
      };
    },
  });

  const client = await daemon.openTCPClient();

  const pushed: DaemonEvent[] = [];

  client.onEvent = (event) => {
    pushed.push(event);
  };

  await client.sendHello('atc/test-gateway', { token: 'a'.repeat(32) });
  await daemon.client.sendRequest('session.spawn', { cwd: daemon.directory, resume: 'a-1' });

  await waitFor(() => {
    expect(daemon.events).toPartiallyContain({ ev: 'SessionAdded' });
  });

  await client.sendRequest('session.list', {}, 'gw');

  expect(pushed).toStrictEqual([]);
});

test('it pushes a TCP connection no event of a session outside its targets', async () => {
  const daemon = await startTestDaemon({
    options: (paths) => {
      writeFileSync(join(paths.directory, 'gateway-token'), `${'a'.repeat(32)}\n`);

      const targets = collectTargets(
        { local: { provider: 'local-pty' }, box: { provider: 'local-pty', size: 2 } },
        undefined,
      );

      return {
        adapter: buildMockAgentAdapter(),
        principals: new Map([['gw', ['local']]]),
        listen: { host: '127.0.0.1', port: 0, tokenFile: join(paths.directory, 'gateway-token') },
        targets: buildStubTargets(targets.targets, { spawned: [] }),
        defaultTarget: targets.defaultTarget,
        targetErrors: targets.errors,
      };
    },
  });

  const client = await daemon.openTCPClient();

  const pushed: DaemonEvent[] = [];

  client.onEvent = (event) => {
    pushed.push(event);
  };

  await client.sendRequest('daemon.hello', {
    client: 'atc/test-gateway',
    principal: 'gw',
    auth: { scheme: 'bearer', token: 'a'.repeat(32) },
  });

  const outside = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    resume: 'a-1',
    target: 'box',
  });

  const inside = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    resume: 'a-2',
    target: 'local',
  });

  const outsideID = getRecord(outside, 'session')['id'];
  const insideID = getRecord(inside, 'session')['id'];

  // The feed delivers in order, so once the connection holds the event of the session it may
  // see, the event of the session spawned before it has had its turn.
  await waitFor(() => {
    expect(pushed).toContainEqual(
      expect.objectContaining({
        ev: 'SessionAdded',
        session: expect.objectContaining({ id: insideID }),
      }),
    );
  });

  expect(pushed.filter((event) => JSON.stringify(event).includes(String(outsideID)))).toStrictEqual(
    [],
  );
});

test('it closes a TCP connection whose token a reload removes', async () => {
  const daemon = await startTestDaemon({
    options: (paths) => {
      writeFileSync(
        join(paths.directory, 'gateway-token'),
        `${'a'.repeat(32)}\n${'b'.repeat(40)}\n`,
      );

      return {
        adapter: buildMockAgentAdapter(),
        principals: new Map([['gw', ['local']]]),
        listen: { host: '127.0.0.1', port: 0, tokenFile: join(paths.directory, 'gateway-token') },
      };
    },
  });

  const removed = await daemon.openTCPClient();

  const closed = Promise.withResolvers<void>();

  removed.onClose = () => {
    closed.resolve();
  };

  await removed.sendHello('atc/test-gateway', { token: 'a'.repeat(32) });

  writeFileSync(join(daemon.directory, 'gateway-token'), `${'b'.repeat(40)}\n`);

  daemon.daemon.refreshTokens();

  await closed.promise;

  await expect(removed.sendRequest('session.list', {}, 'gw')).rejects.toMatchObject({
    code: 'internal',
    message: 'connection closed',
  });
});

test('it keeps serving a TCP connection whose token a reload keeps', async () => {
  const daemon = await startTestDaemon({
    options: (paths) => {
      writeFileSync(
        join(paths.directory, 'gateway-token'),
        `${'a'.repeat(32)}\n${'b'.repeat(40)}\n`,
      );

      return {
        adapter: buildMockAgentAdapter(),
        principals: new Map([['gw', ['local']]]),
        listen: { host: '127.0.0.1', port: 0, tokenFile: join(paths.directory, 'gateway-token') },
      };
    },
  });

  const kept = await daemon.openTCPClient();

  await kept.sendHello('atc/test-gateway', { token: 'b'.repeat(40) });

  writeFileSync(join(daemon.directory, 'gateway-token'), `${'b'.repeat(40)}\n`);

  daemon.daemon.refreshTokens();

  const listed = await kept.sendRequest('session.list', {}, 'gw');

  expect(listed).toStrictEqual({ sessions: [] });
});

test('it refuses a handshake with a token a reload removed', async () => {
  const daemon = await startTestDaemon({
    options: (paths) => {
      writeFileSync(join(paths.directory, 'gateway-token'), `${'a'.repeat(32)}\n`);

      return {
        adapter: buildMockAgentAdapter(),
        principals: new Map([['gw', ['local']]]),
        listen: { host: '127.0.0.1', port: 0, tokenFile: join(paths.directory, 'gateway-token') },
      };
    },
  });

  writeFileSync(join(daemon.directory, 'gateway-token'), `${'b'.repeat(40)}\n`);

  daemon.daemon.refreshTokens();

  const client = await daemon.openTCPClient();

  await expect(
    client.sendHello('atc/test-gateway', { token: 'a'.repeat(32) }),
  ).rejects.toMatchObject({
    code: 'unauthorized',
  });
});

test('it closes every TCP connection after an invalid reload', async () => {
  const daemon = await startTestDaemon({
    options: (paths) => {
      writeFileSync(join(paths.directory, 'gateway-token'), `${'a'.repeat(32)}\n`);

      return {
        adapter: buildMockAgentAdapter(),
        principals: new Map([['gw', ['local']]]),
        listen: { host: '127.0.0.1', port: 0, tokenFile: join(paths.directory, 'gateway-token') },
      };
    },
  });

  const open = await daemon.openTCPClient();

  const closed = Promise.withResolvers<void>();

  open.onClose = () => {
    closed.resolve();
  };

  await open.sendHello('atc/test-gateway', { token: 'a'.repeat(32) });

  writeFileSync(join(daemon.directory, 'gateway-token'), `${'a'.repeat(32)}\nshort\n`);

  daemon.daemon.refreshTokens();

  await closed.promise;

  await expect(open.sendRequest('session.list', {}, 'gw')).rejects.toMatchObject({
    code: 'internal',
    message: 'connection closed',
  });
});

test('it refuses every handshake after an invalid reload and logs the failed reload', async () => {
  const daemon = await startTestDaemon({
    options: (paths) => {
      writeFileSync(join(paths.directory, 'gateway-token'), `${'a'.repeat(32)}\n`);

      return {
        adapter: buildMockAgentAdapter(),
        principals: new Map([['gw', ['local']]]),
        listen: { host: '127.0.0.1', port: 0, tokenFile: join(paths.directory, 'gateway-token') },
      };
    },
  });

  writeFileSync(join(daemon.directory, 'gateway-token'), `${'a'.repeat(32)}\nshort\n`);

  daemon.daemon.refreshTokens();

  const client = await daemon.openTCPClient();

  await expect(
    client.sendHello('atc/test-gateway', { token: 'a'.repeat(32) }),
  ).rejects.toMatchObject({
    code: 'unauthorized',
  });

  expect(daemon.logs).toStrictEqual([
    expect.toStartWith('atc tcp event=listening '),
    expect.toInclude('token reload failed'),
    'atc tcp event=handshake_refused peer=127.0.0.1 reason=unauthorized count=1',
  ]);
});

test('it takes handshakes again after a valid reload follows an invalid one', async () => {
  const daemon = await startTestDaemon({
    options: (paths) => {
      writeFileSync(join(paths.directory, 'gateway-token'), `${'a'.repeat(32)}\n`);

      return {
        adapter: buildMockAgentAdapter(),
        principals: new Map([['gw', ['local']]]),
        listen: { host: '127.0.0.1', port: 0, tokenFile: join(paths.directory, 'gateway-token') },
      };
    },
  });

  writeFileSync(join(daemon.directory, 'gateway-token'), '');

  daemon.daemon.refreshTokens();

  const afterInvalid = [...daemon.logs];

  writeFileSync(join(daemon.directory, 'gateway-token'), `${'a'.repeat(32)}\n`);

  daemon.daemon.refreshTokens();

  const client = await daemon.openTCPClient();
  const hello = await client.sendHello('atc/test-gateway', { token: 'a'.repeat(32) });

  expect(afterInvalid).toSatisfyAny((line: string) => line.includes('token reload failed'));
  expect(hello).toContainKey('daemonID');
});

test('it delays the next handshake from an address by the failure delay after five failures within a minute', async () => {
  const clock = buildStubClock(0);

  const daemon = await startTestDaemon({
    options: (paths) => {
      writeFileSync(join(paths.directory, 'gateway-token'), `${'a'.repeat(32)}\n`);

      return {
        adapter: buildMockAgentAdapter(),
        principals: new Map(),
        clock,
        listen: {
          host: '127.0.0.1',
          port: 0,
          tokenFile: join(paths.directory, 'gateway-token'),
          failureDelayMs: 600,
        },
      };
    },
  });

  const failing = await Promise.all(Array.from({ length: 5 }, () => daemon.openTCPClient()));

  await Promise.allSettled(
    failing.map((client) => client.sendHello('atc/test-gateway', { token: 'b'.repeat(40) })),
  );

  const client = await daemon.openTCPClient();

  const hello = Promise.allSettled([
    client.sendHello('atc/test-gateway', { token: 'a'.repeat(32) }),
  ]);

  onTestFinished(() => hello);

  await waitFor(() => {
    expect(clock.collectPending()).toStrictEqual([600]);
  });

  expect(Bun.peek.status(hello)).toBe('pending');
});

test('it answers a delayed handshake once the failure delay passes', async () => {
  const clock = buildStubClock(0);

  const daemon = await startTestDaemon({
    options: (paths) => {
      writeFileSync(join(paths.directory, 'gateway-token'), `${'a'.repeat(32)}\n`);

      return {
        adapter: buildMockAgentAdapter(),
        principals: new Map(),
        clock,
        listen: {
          host: '127.0.0.1',
          port: 0,
          tokenFile: join(paths.directory, 'gateway-token'),
          failureDelayMs: 600,
        },
      };
    },
  });

  const failing = await Promise.all(Array.from({ length: 5 }, () => daemon.openTCPClient()));

  await Promise.allSettled(
    failing.map((client) => client.sendHello('atc/test-gateway', { token: 'b'.repeat(40) })),
  );

  const client = await daemon.openTCPClient();

  const hello = client.sendHello('atc/test-gateway', { token: 'a'.repeat(32) });

  await waitFor(() => {
    expect(clock.collectPending()).toStrictEqual([600]);
  });

  const before = Bun.peek.status(hello);

  clock.advance(600);

  const answered = await hello;

  expect(before).toBe('pending');
  expect(answered).toMatchObject({ daemonID: expect.toBeString() });
});

test('it answers the handshake at once before an address has failed five times', async () => {
  const clock = buildStubClock(0);

  const daemon = await startTestDaemon({
    options: (paths) => {
      writeFileSync(join(paths.directory, 'gateway-token'), `${'a'.repeat(32)}\n`);

      return {
        adapter: buildMockAgentAdapter(),
        principals: new Map(),
        clock,
        listen: {
          host: '127.0.0.1',
          port: 0,
          tokenFile: join(paths.directory, 'gateway-token'),
          failureDelayMs: 600,
        },
      };
    },
  });

  const failing = await Promise.all(Array.from({ length: 4 }, () => daemon.openTCPClient()));

  const failed = await Promise.allSettled(
    failing.map((client) => client.sendHello('atc/test-gateway', { token: 'b'.repeat(40) })),
  );

  const client = await daemon.openTCPClient();
  const hello = await client.sendHello('atc/test-gateway', { token: 'a'.repeat(32) });

  expect(failed).toMatchObject([
    { status: 'rejected', reason: { code: 'unauthorized' } },
    { status: 'rejected', reason: { code: 'unauthorized' } },
    { status: 'rejected', reason: { code: 'unauthorized' } },
    { status: 'rejected', reason: { code: 'unauthorized' } },
  ]);

  expect(hello).toMatchObject({ daemonID: expect.toBeString() });
  expect(clock.collectPending()).toStrictEqual([]);
});

test('it refuses to start a listener on an address outside the allowed ranges', async () => {
  const ctx = setupTest();

  writeFileSync(ctx.tokenFile, `${'a'.repeat(32)}\n`);

  await expect(
    startDaemon({
      legacyBrokerPlaceholders: [],
      socketPath: ctx.socketPath,
      reporterSocketPath: ctx.reporterSocketPath,
      build: 'atc/test-build',
      targets: buildStubTargets([LOCAL_TARGET], { spawned: [] }),
      adapter: buildMockAgentAdapter(),
      ...buildTestStoreOptions(ctx.dbPath),
      statusPath: ctx.statusPath,
      listen: { host: '0.0.0.0', port: 0, tokenFile: ctx.tokenFile },
    }),
  ).rejects.toMatchObject({ code: 'listen_refused' });
});

test('it refuses to start a listener whose token file holds a short token', async () => {
  const ctx = setupTest();

  writeFileSync(ctx.tokenFile, 'short\n');

  await expect(
    startDaemon({
      legacyBrokerPlaceholders: [],
      socketPath: ctx.socketPath,
      reporterSocketPath: ctx.reporterSocketPath,
      build: 'atc/test-build',
      targets: buildStubTargets([LOCAL_TARGET], { spawned: [] }),
      adapter: buildMockAgentAdapter(),
      ...buildTestStoreOptions(ctx.dbPath),
      statusPath: ctx.statusPath,
      listen: { host: '127.0.0.1', port: 0, tokenFile: ctx.tokenFile },
    }),
  ).rejects.toMatchObject({ code: 'listen_refused' });
});

test('it logs the address and port the TCP listener bound', async () => {
  const daemon = await startTestDaemon({
    options: (paths) => {
      writeFileSync(join(paths.directory, 'gateway-token'), `${'a'.repeat(32)}\n`);

      return {
        adapter: buildMockAgentAdapter(),
        principals: new Map(),
        listen: { host: '127.0.0.1', port: 0, tokenFile: join(paths.directory, 'gateway-token') },
      };
    },
  });

  expect(daemon.logs).toStrictEqual([
    `atc tcp event=listening host=127.0.0.1 port=${String(daemon.daemon.listenPort)}`,
  ]);
});

test('it logs no listener start when the TCP listener cannot bind', async () => {
  const ctx = setupTest();
  const held = Bun.listen({ hostname: '127.0.0.1', port: 0, socket: { data() {} } });

  onTestFinished(() => {
    held.stop(true);
  });

  const logged: string[] = [];

  writeFileSync(ctx.tokenFile, `${'a'.repeat(32)}\n`);

  const started = startDaemon({
    legacyBrokerPlaceholders: [],
    socketPath: ctx.socketPath,
    reporterSocketPath: ctx.reporterSocketPath,
    build: 'atc/test-build',
    targets: buildStubTargets([LOCAL_TARGET], { spawned: [] }),
    adapter: buildMockAgentAdapter(),
    ...buildTestStoreOptions(ctx.dbPath),
    statusPath: ctx.statusPath,
    listen: { host: '127.0.0.1', port: held.port, tokenFile: ctx.tokenFile },
    log: (line) => {
      logged.push(line);
    },
  });

  await expect(started).rejects.toMatchObject({ code: 'listen_refused' });

  expect(logged).toStrictEqual([]);
});

test('it logs a refused handshake with the peer and the reason', async () => {
  const daemon = await startTestDaemon({
    options: (paths) => {
      writeFileSync(join(paths.directory, 'gateway-token'), `${'a'.repeat(32)}\n`);

      return {
        adapter: buildMockAgentAdapter(),
        principals: new Map(),
        listen: { host: '127.0.0.1', port: 0, tokenFile: join(paths.directory, 'gateway-token') },
      };
    },
  });

  const client = await daemon.openTCPClient();

  await Promise.allSettled([client.sendHello('atc/test-gateway', { token: 'b'.repeat(40) })]);

  expect(daemon.logs.slice(1)).toStrictEqual([
    'atc tcp event=handshake_refused peer=127.0.0.1 reason=unauthorized count=1',
  ]);
});

test('it logs no part of the token a refused handshake presents', async () => {
  const presented = randomBytes(24).toString('hex');

  const daemon = await startTestDaemon({
    options: (paths) => {
      writeFileSync(join(paths.directory, 'gateway-token'), `${'a'.repeat(32)}\n`);

      return {
        adapter: buildMockAgentAdapter(),
        principals: new Map(),
        listen: { host: '127.0.0.1', port: 0, tokenFile: join(paths.directory, 'gateway-token') },
      };
    },
  });

  const client = await daemon.openTCPClient();

  const refused = client.sendHello('atc/test-gateway', { token: presented });

  await expect(refused).rejects.toMatchObject({ code: 'unauthorized' });

  expect(
    Array.from({ length: presented.length - 7 }, (_, at) => presented.slice(at, at + 8)),
  ).toSatisfyAll((part: string) => !daemon.logs.join('\n').includes(part));
});

test('it logs a refused principal as unlisted with the peer', async () => {
  const daemon = await startTestDaemon({
    options: (paths) => {
      writeFileSync(join(paths.directory, 'gateway-token'), `${'a'.repeat(32)}\n`);

      return {
        adapter: buildMockAgentAdapter(),
        principals: new Map([['gw', ['local']]]),
        listen: { host: '127.0.0.1', port: 0, tokenFile: join(paths.directory, 'gateway-token') },
      };
    },
  });

  const client = await daemon.openTCPClient();

  await Promise.allSettled([
    client.sendRequest('daemon.hello', {
      client: 'atc/test-gateway',
      principal: 'other',
      auth: { scheme: 'bearer', token: 'a'.repeat(32) },
    }),
  ]);

  expect(daemon.logs.slice(1)).toStrictEqual([
    'atc tcp event=principal_refused peer=127.0.0.1 principal=unlisted count=1',
  ]);
});

test('it logs a principal refused on a request after the handshake', async () => {
  const daemon = await startTestDaemon({
    options: (paths) => {
      writeFileSync(join(paths.directory, 'gateway-token'), `${'a'.repeat(32)}\n`);

      return {
        adapter: buildMockAgentAdapter(),
        principals: new Map([['gw', ['local']]]),
        listen: { host: '127.0.0.1', port: 0, tokenFile: join(paths.directory, 'gateway-token') },
      };
    },
  });

  const client = await daemon.openTCPClient();

  await client.sendHello('atc/test-gateway', { token: 'a'.repeat(32) });
  await Promise.allSettled([client.sendRequest('session.list', {}, 'other')]);

  expect(daemon.logs.slice(1)).toStrictEqual([
    'atc tcp event=principal_refused peer=127.0.0.1 principal=unlisted count=1',
  ]);
});

test('it logs a token sent in pieces as a refused principal as unlisted', async () => {
  const token = randomBytes(24).toString('hex');

  const daemon = await startTestDaemon({
    options: (paths) => {
      writeFileSync(join(paths.directory, 'gateway-token'), `${token}\n`);

      return {
        adapter: buildMockAgentAdapter(),
        principals: new Map([['gw', ['local']]]),
        listen: { host: '127.0.0.1', port: 0, tokenFile: join(paths.directory, 'gateway-token') },
      };
    },
  });

  const client = await daemon.openTCPClient();

  await Promise.allSettled([
    client.sendRequest('daemon.hello', {
      client: 'atc/test-gateway',
      principal: Array.from({ length: 7 }, (_, at) => token.slice(at * 7, at * 7 + 7)).join('.'),
      auth: { scheme: 'bearer', token },
    }),
  ]);

  expect(daemon.logs.slice(1)).toStrictEqual([
    'atc tcp event=principal_refused peer=127.0.0.1 principal=unlisted count=1',
  ]);
});

test('it logs no part of a token sent in pieces as a refused principal', async () => {
  const token = randomBytes(24).toString('hex');

  const daemon = await startTestDaemon({
    options: (paths) => {
      writeFileSync(join(paths.directory, 'gateway-token'), `${token}\n`);

      return {
        adapter: buildMockAgentAdapter(),
        principals: new Map([['gw', ['local']]]),
        listen: { host: '127.0.0.1', port: 0, tokenFile: join(paths.directory, 'gateway-token') },
      };
    },
  });

  const client = await daemon.openTCPClient();

  const refused = client.sendRequest('daemon.hello', {
    client: 'atc/test-gateway',
    principal: Array.from({ length: 7 }, (_, at) => token.slice(at * 7, at * 7 + 7)).join('.'),
    auth: { scheme: 'bearer', token },
  });

  await expect(refused).rejects.toMatchObject({ code: 'unauthorized' });

  expect(Array.from({ length: token.length - 3 }, (_, at) => token.slice(at, at + 4))).toSatisfyAll(
    (part: string) => !daemon.logs.slice(1).join('\n').includes(part),
  );
});

test('it logs no principal line for a listed principal', async () => {
  const daemon = await startTestDaemon({
    options: (paths) => {
      writeFileSync(join(paths.directory, 'gateway-token'), `${'a'.repeat(32)}\n`);

      return {
        adapter: buildMockAgentAdapter(),
        principals: new Map([['gw', ['local']]]),
        listen: { host: '127.0.0.1', port: 0, tokenFile: join(paths.directory, 'gateway-token') },
      };
    },
  });

  const client = await daemon.openTCPClient();

  await client.sendRequest('daemon.hello', {
    client: 'atc/test-gateway',
    principal: 'gw',
    auth: { scheme: 'bearer', token: 'a'.repeat(32) },
  });

  expect(daemon.logs.slice(1)).toStrictEqual([]);
});

test('it logs no control character of a refused principal', async () => {
  const daemon = await startTestDaemon({
    options: (paths) => {
      writeFileSync(join(paths.directory, 'gateway-token'), `${'a'.repeat(32)}\n`);

      return {
        adapter: buildMockAgentAdapter(),
        principals: new Map([['gw', ['local']]]),
        listen: { host: '127.0.0.1', port: 0, tokenFile: join(paths.directory, 'gateway-token') },
      };
    },
  });

  const client = await daemon.openTCPClient();

  await Promise.allSettled([
    client.sendRequest('daemon.hello', {
      client: 'atc/test-gateway',
      principal: 'ops\u001B[2J\r\natc tcp event=listening\u009B',
      auth: { scheme: 'bearer', token: 'a'.repeat(32) },
    }),
  ]);

  expect(daemon.logs.slice(1)).toStrictEqual([
    'atc tcp event=principal_refused peer=127.0.0.1 principal=unlisted count=1',
  ]);
});

test('it folds repeated refusals from one peer within the window into one line', async () => {
  const ctx = setupTest();
  const listener = ctx.startListener({ refusalLogIntervalMs: 60_000 });

  for (let attempt = 0; attempt < 3; attempt++) {
    await ctx.refuse(listener.port);
  }

  ctx.clock.advance(59_999);

  await ctx.refuse(listener.port);

  expect(ctx.logs.slice(1)).toStrictEqual([
    'atc tcp event=handshake_refused peer=127.0.0.1 reason=unauthorized count=1',
  ]);
});

test('it logs a refusal after the window as a new line after the count of the folded ones', async () => {
  const ctx = setupTest();
  const listener = ctx.startListener({ refusalLogIntervalMs: 60_000 });

  for (let attempt = 0; attempt < 3; attempt++) {
    await ctx.refuse(listener.port);
  }

  ctx.clock.advance(60_000);

  await ctx.refuse(listener.port);

  expect(ctx.logs.slice(1)).toStrictEqual([
    'atc tcp event=handshake_refused peer=127.0.0.1 reason=unauthorized count=1',
    'atc tcp event=handshake_refused peer=127.0.0.1 reason=unauthorized count=2',
    'atc tcp event=handshake_refused peer=127.0.0.1 reason=unauthorized count=1',
  ]);
});

test('it logs a line for each new peer while the cap of refusal windows has room', async () => {
  const ctx = setupTest();
  const listener = ctx.startListener({ maxRefusalWindows: 4 });

  for (const localAddress of [
    '127.0.0.2',
    '127.0.0.3',
    '127.0.0.4',
    '127.0.0.5',
    '127.0.0.2',
    '127.0.0.3',
  ]) {
    await ctx.refuse(listener.port, localAddress);
  }

  expect(ctx.logs.slice(1)).toStrictEqual([
    'atc tcp event=handshake_refused peer=127.0.0.2 reason=unauthorized count=1',
    'atc tcp event=handshake_refused peer=127.0.0.3 reason=unauthorized count=1',
    'atc tcp event=handshake_refused peer=127.0.0.4 reason=unauthorized count=1',
    'atc tcp event=handshake_refused peer=127.0.0.5 reason=unauthorized count=1',
  ]);
});

test('it folds refusals from peers past the cap of refusal windows into one overflow line', async () => {
  const ctx = setupTest();
  const listener = ctx.startListener({ maxRefusalWindows: 2 });

  for (const localAddress of Array.from({ length: 4 }, () => [
    '127.0.0.2',
    '127.0.0.3',
    '127.0.0.4',
    '127.0.0.5',
  ]).flat()) {
    await ctx.refuse(listener.port, localAddress);
  }

  expect(ctx.logs.slice(1)).toStrictEqual([
    'atc tcp event=handshake_refused peer=127.0.0.2 reason=unauthorized count=1',
    'atc tcp event=handshake_refused peer=127.0.0.3 reason=unauthorized count=1',
    'atc tcp event=refused peer=overflow count=1',
  ]);
});

test('it refuses a listener whose port another socket holds', async () => {
  const ctx = setupTest();
  const held = Bun.listen({ hostname: '127.0.0.1', port: 0, socket: { data() {} } });

  onTestFinished(() => {
    held.stop(true);
  });

  writeFileSync(ctx.tokenFile, `${'a'.repeat(32)}\n`);

  await expect(
    startDaemon({
      legacyBrokerPlaceholders: [],
      socketPath: ctx.socketPath,
      reporterSocketPath: ctx.reporterSocketPath,
      build: 'atc/test-build',
      targets: buildStubTargets([LOCAL_TARGET], { spawned: [] }),
      adapter: buildMockAgentAdapter(),
      ...buildTestStoreOptions(ctx.dbPath),
      statusPath: ctx.statusPath,
      listen: { host: '127.0.0.1', port: held.port, tokenFile: ctx.tokenFile },
    }),
  ).rejects.toMatchObject({
    code: 'listen_refused',
    message: `atc daemon: --listen cannot bind 127.0.0.1:${held.port} (EADDRINUSE)`,
  });
});

test('it releases the daemon lock and leaves no socket or record behind when the listener cannot bind', async () => {
  const ctx = setupTest();
  const held = Bun.listen({ hostname: '127.0.0.1', port: 0, socket: { data() {} } });

  onTestFinished(() => {
    held.stop(true);
  });

  writeFileSync(ctx.tokenFile, `${'a'.repeat(32)}\n`);

  const started = startDaemon({
    legacyBrokerPlaceholders: [],
    socketPath: ctx.socketPath,
    reporterSocketPath: ctx.reporterSocketPath,
    build: 'atc/test-build',
    targets: buildStubTargets([LOCAL_TARGET], { spawned: [] }),
    adapter: buildMockAgentAdapter(),
    ...buildTestStoreOptions(ctx.dbPath),
    statusPath: ctx.statusPath,
    listen: { host: '127.0.0.1', port: held.port, tokenFile: ctx.tokenFile },
  });

  await Promise.allSettled([started]);

  const statePaths = buildDaemonStatePaths(dirname(ctx.dbPath));

  const lock = await claimDaemonLock(statePaths.lockFile, 0);

  registerTestCleanup(() => {
    lock?.dispose();
  });

  await expect(started).rejects.toMatchObject({ code: 'listen_refused' });

  expect(lock).not.toBeNil();
  expect(existsSync(ctx.socketPath)).toBe(false);
  expect(existsSync(statePaths.recordFile)).toBe(false);
});

test('it closes an unauthenticated TCP connection that sends a malformed line without a reply', async () => {
  const daemon = await startTestDaemon({
    options: (paths) => {
      writeFileSync(join(paths.directory, 'gateway-token'), `${'a'.repeat(32)}\n`);

      return {
        adapter: buildMockAgentAdapter(),
        principals: new Map(),
        listen: { host: '127.0.0.1', port: 0, tokenFile: join(paths.directory, 'gateway-token') },
      };
    },
  });

  const closed = Promise.withResolvers<void>();
  const received: string[] = [];

  const peer = await Bun.connect({
    hostname: '127.0.0.1',
    port: daemon.daemon.listenPort ?? 0,
    socket: {
      open(socket) {
        socket.write('{}\n');
      },
      data(_socket, buf) {
        received.push(buf.toString());
      },
      close() {
        closed.resolve();
      },
      error() {},
    },
  });

  registerTestCleanup(() => {
    peer.terminate();
  });

  await closed.promise;

  expect(received).toStrictEqual([]);
});

test('it counts lines before the handshake as failed handshakes toward the delay', async () => {
  const clock = buildStubClock(0);

  const daemon = await startTestDaemon({
    options: (paths) => {
      writeFileSync(join(paths.directory, 'gateway-token'), `${'a'.repeat(32)}\n`);

      return {
        adapter: buildMockAgentAdapter(),
        principals: new Map(),
        clock,
        listen: {
          host: '127.0.0.1',
          port: 0,
          tokenFile: join(paths.directory, 'gateway-token'),
          failureDelayMs: 600,
        },
      };
    },
  });

  for (const line of [
    '{}',
    'nope',
    '{"v":4,"id":1,"m":"session.list"}',
    '{"v":4,"ev":"X"}',
    '{}',
  ]) {
    const closed = Promise.withResolvers<void>();

    const peer = await Bun.connect({
      hostname: '127.0.0.1',
      port: daemon.daemon.listenPort ?? 0,
      socket: {
        open(socket) {
          socket.write(`${line}\n`);
        },
        data() {},
        close() {
          closed.resolve();
        },
        error() {},
      },
    });

    registerTestCleanup(() => {
      peer.terminate();
    });

    await closed.promise;
  }

  const client = await daemon.openTCPClient();

  const hello = Promise.allSettled([
    client.sendHello('atc/test-gateway', { token: 'a'.repeat(32) }),
  ]);

  onTestFinished(() => hello);

  await waitFor(() => {
    expect(clock.collectPending()).toStrictEqual([600]);
  });

  expect(Bun.peek.status(hello)).toBe('pending');
});

test('it refuses a second handshake on a TCP connection, which keeps its first principal', async () => {
  const daemon = await startTestDaemon({
    options: (paths) => {
      writeFileSync(join(paths.directory, 'gateway-token'), `${'a'.repeat(32)}\n`);

      return {
        adapter: buildMockAgentAdapter(),
        principals: new Map([
          ['gw-a', ['local']],
          ['gw-b', []],
        ]),
        listen: { host: '127.0.0.1', port: 0, tokenFile: join(paths.directory, 'gateway-token') },
      };
    },
  });

  const spawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    resume: 'a-1',
  });

  const client = await daemon.openTCPClient();

  await client.sendRequest('daemon.hello', {
    client: 'atc/test-gateway',
    principal: 'gw-a',
    auth: { scheme: 'bearer', token: 'a'.repeat(32) },
  });

  await client.sendRequest(
    'session.attach',
    { session: getRecord(spawned, 'session')['id'] },
    'gw-a',
  );

  await expect(
    client.sendRequest('daemon.hello', {
      client: 'atc/test-gateway',
      principal: 'gw-b',
      auth: { scheme: 'bearer', token: 'a'.repeat(32) },
    }),
  ).rejects.toMatchObject({
    code: 'unauthorized',
    message: 'a connection takes one handshake',
  });

  const listed = await client.sendRequest('session.list', {}, 'gw-a');

  expect(listed['sessions']).toHaveLength(1);
});

test('it closes a TCP peer that floods lines behind its delayed handshake', async () => {
  const clock = buildStubClock(0);

  const daemon = await startTestDaemon({
    options: (paths) => {
      writeFileSync(join(paths.directory, 'gateway-token'), `${'a'.repeat(32)}\n`);

      return {
        adapter: buildMockAgentAdapter(),
        principals: new Map(),
        clock,
        listen: {
          host: '127.0.0.1',
          port: 0,
          tokenFile: join(paths.directory, 'gateway-token'),
          failureDelayMs: 1500,
        },
      };
    },
  });

  const failing = await Promise.all(Array.from({ length: 5 }, () => daemon.openTCPClient()));

  await Promise.allSettled(
    failing.map((client) => client.sendHello('atc/test-gateway', { token: 'b'.repeat(40) })),
  );

  const hello = buildPeerRequestLine('1', '/daemon/hello', {
    client: 'atc/test-gateway',
    auth: { scheme: 'bearer', token: 'a'.repeat(32) },
  });

  const flooded = Promise.withResolvers<void>();

  const flood = await Bun.connect({
    hostname: '127.0.0.1',
    port: daemon.daemon.listenPort ?? 0,
    socket: {
      open(socket) {
        socket.write(hello);
      },
      data() {},
      close() {
        flooded.resolve();
      },
      error() {},
    },
  });

  registerTestCleanup(() => {
    flood.terminate();
  });

  await waitFor(() => {
    expect(clock.collectPending()).toStrictEqual([1500]);
  });

  flood.write(hello.repeat(100_000));

  await flooded.promise;

  expect(daemon.logs.slice(2)).toStrictEqual([
    'atc tcp event=handshake_refused peer=127.0.0.1 reason=unexpected_line count=1',
    'atc tcp event=handshake_refused peer=127.0.0.1 reason=closed_during_delay count=1',
  ]);
});

test('it refuses at once a handshake that would wait while the cap of delayed handshakes is full', async () => {
  const clock = buildStubClock(0);

  const daemon = await startTestDaemon({
    options: (paths) => {
      writeFileSync(join(paths.directory, 'gateway-token'), `${'a'.repeat(32)}\n`);

      return {
        adapter: buildMockAgentAdapter(),
        principals: new Map(),
        clock,
        listen: {
          host: '127.0.0.1',
          port: 0,
          tokenFile: join(paths.directory, 'gateway-token'),
          failureDelayMs: 1500,
          maxDelayedHandshakes: 3,
        },
      };
    },
  });

  const failing = await Promise.all(Array.from({ length: 5 }, () => daemon.openTCPClient()));

  await Promise.allSettled(
    failing.map((client) => client.sendHello('atc/test-gateway', { token: 'b'.repeat(40) })),
  );

  const waiting = await Promise.all(Array.from({ length: 3 }, () => daemon.openTCPClient()));

  const held = Promise.allSettled(
    waiting.map((client) => client.sendHello('atc/test-gateway', { token: 'a'.repeat(32) })),
  );

  onTestFinished(() => held);

  await waitFor(() => {
    expect(clock.collectPending()).toStrictEqual([1500, 1500, 1500]);
  });

  const over = await daemon.openTCPClient();

  // The clock never moves, so only a refusal that waits on no delay settles.
  await expect(over.sendHello('atc/test-gateway', { token: 'a'.repeat(32) })).rejects.toMatchObject(
    {
      code: 'unauthorized',
    },
  );
});

test('it answers the held handshakes once the delay passes after the cap refused another', async () => {
  const clock = buildStubClock(0);

  const daemon = await startTestDaemon({
    options: (paths) => {
      writeFileSync(join(paths.directory, 'gateway-token'), `${'a'.repeat(32)}\n`);

      return {
        adapter: buildMockAgentAdapter(),
        principals: new Map(),
        clock,
        listen: {
          host: '127.0.0.1',
          port: 0,
          tokenFile: join(paths.directory, 'gateway-token'),
          failureDelayMs: 1500,
          maxDelayedHandshakes: 3,
        },
      };
    },
  });

  const failing = await Promise.all(Array.from({ length: 5 }, () => daemon.openTCPClient()));

  await Promise.allSettled(
    failing.map((client) => client.sendHello('atc/test-gateway', { token: 'b'.repeat(40) })),
  );

  const waiting = await Promise.all(Array.from({ length: 3 }, () => daemon.openTCPClient()));

  const held = Promise.all(
    waiting.map((client) => client.sendHello('atc/test-gateway', { token: 'a'.repeat(32) })),
  );

  await waitFor(() => {
    expect(clock.collectPending()).toStrictEqual([1500, 1500, 1500]);
  });

  const over = await daemon.openTCPClient();

  const refused = over.sendHello('atc/test-gateway', { token: 'a'.repeat(32) });

  await Promise.allSettled([refused]);

  clock.advance(1500);

  const answers = await held;

  await expect(refused).rejects.toMatchObject({ code: 'unauthorized' });

  expect<readonly unknown[]>(answers).toStrictEqual([
    expect.objectContaining({ daemonID: expect.toBeString() }),
    expect.objectContaining({ daemonID: expect.toBeString() }),
    expect.objectContaining({ daemonID: expect.toBeString() }),
  ]);
});

test('it cancels the delay timer of a delayed handshake once its socket closes', async () => {
  const clock = buildStubClock(0);

  const daemon = await startTestDaemon({
    options: (paths) => {
      writeFileSync(join(paths.directory, 'gateway-token'), `${'a'.repeat(32)}\n`);

      return {
        adapter: buildMockAgentAdapter(),
        principals: new Map(),
        clock,
        listen: {
          host: '127.0.0.1',
          port: 0,
          tokenFile: join(paths.directory, 'gateway-token'),
          failureDelayMs: 1500,
          maxDelayedHandshakes: 2,
        },
      };
    },
  });

  const failing = await Promise.all(Array.from({ length: 5 }, () => daemon.openTCPClient()));

  await Promise.allSettled(
    failing.map((client) => client.sendHello('atc/test-gateway', { token: 'b'.repeat(40) })),
  );

  const abandoned = await Promise.all(Array.from({ length: 2 }, () => daemon.openTCPClient()));

  const abandonedHellos = Promise.allSettled(
    abandoned.map((client) => client.sendHello('atc/test-gateway', { token: 'a'.repeat(32) })),
  );

  await waitFor(() => {
    expect(clock.collectPending()).toStrictEqual([1500, 1500]);
  });

  for (const client of abandoned) {
    client.stop();
  }

  await abandonedHellos;

  await waitFor(() => {
    expect(clock.collectPending()).toStrictEqual([]);
  });
});

test('it delays a new handshake in the place in the cap that a closed delayed handshake freed', async () => {
  const clock = buildStubClock(0);

  const daemon = await startTestDaemon({
    options: (paths) => {
      writeFileSync(join(paths.directory, 'gateway-token'), `${'a'.repeat(32)}\n`);

      return {
        adapter: buildMockAgentAdapter(),
        principals: new Map(),
        clock,
        listen: {
          host: '127.0.0.1',
          port: 0,
          tokenFile: join(paths.directory, 'gateway-token'),
          failureDelayMs: 1500,
          maxDelayedHandshakes: 2,
        },
      };
    },
  });

  const failing = await Promise.all(Array.from({ length: 5 }, () => daemon.openTCPClient()));

  await Promise.allSettled(
    failing.map((client) => client.sendHello('atc/test-gateway', { token: 'b'.repeat(40) })),
  );

  const abandoned = await Promise.all(Array.from({ length: 2 }, () => daemon.openTCPClient()));

  const abandonedHellos = Promise.allSettled(
    abandoned.map((client) => client.sendHello('atc/test-gateway', { token: 'a'.repeat(32) })),
  );

  await waitFor(() => {
    expect(clock.collectPending()).toStrictEqual([1500, 1500]);
  });

  for (const client of abandoned) {
    client.stop();
  }

  await abandonedHellos;

  await waitFor(() => {
    expect(clock.collectPending()).toStrictEqual([]);
  });

  const client = await daemon.openTCPClient();

  const hello = client.sendHello('atc/test-gateway', { token: 'a'.repeat(32) });

  // A full cap would refuse the handshake at once instead of delaying it.
  await waitFor(() => {
    expect(clock.collectPending()).toStrictEqual([1500]);
  });

  clock.advance(1500);

  const answered = await hello;

  expect(answered).toContainKey('daemonID');
});

test('it answers a local ping while many TCP sockets each send a handshake during the delay', async () => {
  const clock = buildStubClock(0);

  const daemon = await startTestDaemon({
    options: (paths) => {
      writeFileSync(join(paths.directory, 'gateway-token'), `${'a'.repeat(32)}\n`);

      return {
        adapter: buildMockAgentAdapter(),
        principals: new Map(),
        clock,
        listen: {
          host: '127.0.0.1',
          port: 0,
          tokenFile: join(paths.directory, 'gateway-token'),
          failureDelayMs: 1500,
        },
      };
    },
  });

  const failing = await Promise.all(Array.from({ length: 5 }, () => daemon.openTCPClient()));

  await Promise.allSettled(
    failing.map((client) => client.sendHello('atc/test-gateway', { token: 'b'.repeat(40) })),
  );

  const flood = await Promise.all(Array.from({ length: 300 }, () => daemon.openTCPClient()));

  const floodHellos = Promise.allSettled(
    flood.map((client) => client.sendHello('atc/test-gateway', { token: 'b'.repeat(40) })),
  );

  onTestFinished(() => floodHellos);

  await waitFor(() => {
    expect(clock.collectPending()).toHaveLength(64);
  });

  const pinged = await daemon.client.sendRequest('daemon.ping', {});

  expect(pinged).toStrictEqual({});
  expect(clock.collectPending()).toStrictEqual(Array.from({ length: 64 }, () => 1500));
});

test('it answers a local ping as the delay of every held handshake ends at once', async () => {
  const clock = buildStubClock(0);

  const daemon = await startTestDaemon({
    options: (paths) => {
      writeFileSync(join(paths.directory, 'gateway-token'), `${'a'.repeat(32)}\n`);

      return {
        adapter: buildMockAgentAdapter(),
        principals: new Map(),
        clock,
        listen: {
          host: '127.0.0.1',
          port: 0,
          tokenFile: join(paths.directory, 'gateway-token'),
          failureDelayMs: 1500,
        },
      };
    },
  });

  const failing = await Promise.all(Array.from({ length: 5 }, () => daemon.openTCPClient()));

  await Promise.allSettled(
    failing.map((client) => client.sendHello('atc/test-gateway', { token: 'b'.repeat(40) })),
  );

  const flood = await Promise.all(Array.from({ length: 300 }, () => daemon.openTCPClient()));

  const refusedAtOnce: string[] = [];

  const floodHellos = Promise.allSettled(
    flood.map(async (client) => {
      try {
        return await client.sendHello('atc/test-gateway', { token: 'b'.repeat(40) });
      } catch (error) {
        refusedAtOnce.push(String(error));
        throw error;
      }
    }),
  );

  onTestFinished(() => floodHellos);

  // Advance only once every handshake has either started a timer or been refused at once: a
  // handshake that arrives after the delay ends finds a free place and starts a timer that
  // the frozen clock never fires.
  await waitFor(() => {
    expect(clock.collectPending()).toHaveLength(64);
    expect(refusedAtOnce).toHaveLength(236);
  });

  clock.advance(1500);

  const pinged = await daemon.client.sendRequest('daemon.ping', {});
  const settled = await floodHellos;

  expect(pinged).toStrictEqual({});

  expect(settled.map((result) => result.status)).toStrictEqual(
    Array.from({ length: 300 }, () => 'rejected'),
  );

  expect(clock.collectPending()).toStrictEqual([]);
});

test('it pushes a TCP connection whose handshake gives a principal the removal of a session that leaves its reach', async () => {
  const daemon = await startTestDaemon({
    options: (paths) => {
      writeFileSync(join(paths.directory, 'gateway-token'), `${'a'.repeat(32)}\n`);

      const targets = collectTargets(
        { local: { provider: 'local-pty' }, box: { provider: 'local-pty', size: 2 } },
        undefined,
      );

      return {
        adapter: buildMockAgentAdapter(),
        principals: new Map([['gw', ['local']]]),
        listen: { host: '127.0.0.1', port: 0, tokenFile: join(paths.directory, 'gateway-token') },
        targets: buildStubTargets(targets.targets, { spawned: [] }),
        defaultTarget: targets.defaultTarget,
        targetErrors: targets.errors,
      };
    },
  });

  const spawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    resume: 'a-1',
    target: 'local',
  });

  const parent = getRecord(spawned, 'session')['id'];

  const client = await daemon.openTCPClient();

  const pushed: DaemonEvent[] = [];

  client.onEvent = (event) => {
    pushed.push(event);
  };

  await client.sendRequest('daemon.hello', {
    client: 'atc/test-gateway',
    principal: 'gw',
    auth: { scheme: 'bearer', token: 'a'.repeat(32) },
  });

  await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    target: 'box',
    parent,
    resume: 'a-2',
  });

  await waitFor(() => {
    expect<readonly unknown[]>(
      pushed.filter((event) => event.ev === 'SessionRemoved'),
    ).toStrictEqual([expect.objectContaining({ sessionID: parent })]);
  });
});
