import { expect, onTestFinished, test } from 'bun:test';
import { copyFileSync, existsSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { toAgentID } from '@atc/core';
import { buildMockAgentAdapter } from '@atc/plugin-api/test-utils/build-mock-agent-adapter';
import type { HookEvent } from '@atc/protocol/session';
import { openRawDaemonClient as openDaemonClient } from '@atc/protocol/test-utils/open-raw-daemon-client';
import { buildMockFleetEntry } from '@atc/store/test-utils/build-mock-fleet-entry';
import { openTestStateStore } from '@atc/store/test-utils/open-test-state-store';
import { registerTestCleanup, updateEnv, waitFor } from '@zgeoff/testing';
import { createTempDir } from '@zgeoff/testing/fs';
import invariant from 'tiny-invariant';
import { buildStubHeadlessTurns } from './build-stub-headless-turns';
import { startTestDaemon } from './start-test-daemon';

test('it answers a request on the main client without another handshake', async () => {
  const harness = await startTestDaemon();
  const listed = await harness.client.sendRequest('session.list');

  expect(listed).toStrictEqual({ sessions: [] });
});

test('it keeps every socket and state path inside its directory', async () => {
  const harness = await startTestDaemon({ prefix: 'atc-paths-' });

  expect([
    harness.socketPath,
    harness.reporterSocketPath,
    harness.eventsSocketPath,
    harness.dbPath,
    harness.statusPath,
  ]).toStrictEqual([
    join(harness.directory, 'daemon.sock'),
    join(harness.directory, 'reporter.sock'),
    join(harness.directory, 'events.sock'),
    join(harness.directory, 'state.db'),
    join(harness.directory, 'status.json'),
  ]);
});

test('it names the directory by the prefix', async () => {
  const harness = await startTestDaemon({ prefix: 'atc-named-' });

  expect(basename(harness.directory)).toStartWith('atc-named-');
});

test('it hands the options builder the daemon paths', async () => {
  const seen: unknown[] = [];

  const harness = await startTestDaemon({
    options: (paths) => {
      seen.push(paths);

      return {};
    },
  });

  expect(seen).toStrictEqual([
    {
      directory: harness.directory,
      socketPath: harness.socketPath,
      reporterSocketPath: harness.reporterSocketPath,
      eventsSocketPath: harness.eventsSocketPath,
      dbPath: harness.dbPath,
      statusPath: harness.statusPath,
    },
  ]);
});

test('it boots the daemon with the adapters the options give', async () => {
  const harness = await startTestDaemon({
    options: () => ({
      adapter: buildMockAgentAdapter(),
      adapters: [buildMockAgentAdapter({ id: 'grok' })],
    }),
  });

  const listed = await harness.client.sendRequest('agents.list');

  expect(listed['agents']).toIncludeAllPartialMembers([{ id: 'claude' }, { id: 'grok' }]);
});

test('it runs a headless turn through the process start the options give, on the default target', async () => {
  const headless = buildStubHeadlessTurns();

  const harness = await startTestDaemon({
    options: () => ({
      adapter: buildMockAgentAdapter({ headless: headless.headless }),
      startProcess: headless.startProcess,
    }),
  });

  await harness.client.sendRequest('session.spawn', {
    cwd: harness.directory,
    mode: 'headless',
    prompt: 'tidy the parser',
  });

  const turn = await headless.waitForTurn(0);

  expect(turn.request.prompt).toBe('tidy the parser');
});

test('it serves a TCP handshake on the listener the options ask for', async () => {
  const harness = await startTestDaemon({
    options: (paths) => {
      const tokenFile = join(paths.directory, 'tokens');

      writeFileSync(tokenFile, 'a-gateway-token-of-at-least-32-bytes\n');

      return { listen: { host: '127.0.0.1', port: 0, tokenFile } };
    },
  });

  const client = await harness.openTCPClient();

  await expect(
    client.sendHello('atc/test-gateway', { token: 'a-gateway-token-of-at-least-32-bytes' }),
  ).resolves.toContainKey('daemonID');
});

test('it reports the build the config gives in the daemon handshake', async () => {
  const harness = await startTestDaemon({ build: 'atc/6.2.0+kq81zd' });
  const client = await openDaemonClient(harness.socketPath);

  registerTestCleanup(() => {
    client.stop();
  });

  await expect(client.sendHello('atc/test-client')).resolves.toContainEntry([
    'daemon',
    'atc/6.2.0+kq81zd',
  ]);
});

test('it refuses a TCP client when the daemon has no listener', async () => {
  const harness = await startTestDaemon();

  await expect(harness.openTCPClient()).rejects.toThrowWithMessage(
    Error,
    'the test daemon started without a TCP listener',
  );
});

test('it collects the daemon log lines', async () => {
  const harness = await startTestDaemon({
    options: (paths) => {
      const tokenFile = join(paths.directory, 'tokens');

      writeFileSync(tokenFile, 'a-gateway-token-of-at-least-32-bytes\n');

      return { listen: { host: '127.0.0.1', port: 0, tokenFile } };
    },
  });

  const port = harness.daemon.listenPort;

  invariant(port !== null, 'the daemon started without a TCP listener');

  const closed = Promise.withResolvers<void>();

  const socket = await Bun.connect({
    hostname: '127.0.0.1',
    port,
    socket: {
      open(opened) {
        opened.end('not a handshake\n');
      },
      close() {
        closed.resolve();
      },
      data() {},
      error() {},
    },
  });

  registerTestCleanup(() => {
    socket.end();
  });

  await closed.promise;

  await waitFor(() => {
    expect(harness.logs).toContainEqual(expect.stringContaining('atc tcp event=handshake_refused'));
  });
});

test('it leaves the log to the options when they set one', async () => {
  const lines: string[] = [];

  const harness = await startTestDaemon({
    options: (paths) => {
      const tokenFile = join(paths.directory, 'tokens');

      writeFileSync(tokenFile, 'a-gateway-token-of-at-least-32-bytes\n');

      return {
        listen: { host: '127.0.0.1', port: 0, tokenFile },
        log: (line) => {
          lines.push(line);
        },
      };
    },
  });

  const port = harness.daemon.listenPort;

  invariant(port !== null, 'the daemon started without a TCP listener');

  const closed = Promise.withResolvers<void>();

  const socket = await Bun.connect({
    hostname: '127.0.0.1',
    port,
    socket: {
      open(opened) {
        opened.end('not a handshake\n');
      },
      close() {
        closed.resolve();
      },
      data() {},
      error() {},
    },
  });

  registerTestCleanup(() => {
    socket.end();
  });

  await closed.promise;

  await waitFor(() => {
    expect(lines).not.toBeEmpty();
  });

  expect(harness.logs).toBeEmpty();
});

test('it collects the events the main client receives', async () => {
  const harness = await startTestDaemon({
    options: () => ({ adapter: buildMockAgentAdapter() }),
  });

  await harness.client.sendRequest('session.spawn', { cwd: harness.directory, name: 'alpha' });

  await waitFor(() => {
    expect(harness.events).toPartiallyContain({ ev: 'SessionAdded' });
  });
});

test('it collects the events the new main client receives after a restart in the same list', async () => {
  const harness = await startTestDaemon({
    options: () => ({ adapter: buildMockAgentAdapter() }),
  });

  const events = harness.events;

  await harness.restart();

  await harness.client.sendRequest('session.spawn', {
    cwd: harness.directory,
    name: 'after-restart',
  });

  await waitFor(() => {
    expect(events).toPartiallyContain({ ev: 'SessionAdded' });
  });
});

test('it counts each client it opens on the daemon', async () => {
  const harness = await startTestDaemon();

  await harness.openClient();

  expect(harness.daemon.countClients()).toBe(2);
});

test('it sends the handshake params a client opens with', async () => {
  const harness = await startTestDaemon({
    options: () => ({ principals: new Map([['ops', ['local']]]) }),
  });

  const client = await harness.openClient({ principal: 'ops' });

  await expect(client.sendRequest('daemon.quit')).rejects.toMatchObject({
    code: 'unauthorized',
    message: "daemon.quit is open to the daemon's owner only",
  });
});

test('it delivers hook lines to the session they report on', async () => {
  const seen: HookEvent[] = [];

  const harness = await startTestDaemon({
    options: () => ({
      adapter: buildMockAgentAdapter({
        planHookEvents: (event) => {
          seen.push(event);

          return { events: [{ kind: 'heartbeat' }] };
        },
      }),
    }),
  });

  const spawned = await harness.client.sendRequest('session.spawn', {
    cwd: harness.directory,
    name: 'alpha',
  });

  const session = spawned['session'];

  invariant(
    typeof session === 'object' && session !== null && 'id' in session,
    'the spawn returned no session',
  );

  await harness.sendHookLines({ atcId: session.id, event: 'Notification', payload: {} });

  await waitFor(() => {
    expect(seen).toPartiallyContain({ atcId: session.id, event: 'Notification' });
  });
});

test('it delivers every hook line of a large batch', async () => {
  const seen: HookEvent[] = [];

  const harness = await startTestDaemon({
    options: () => ({
      adapter: buildMockAgentAdapter({
        planHookEvents: (event) => {
          seen.push(event);

          return { events: [{ kind: 'heartbeat' }] };
        },
      }),
    }),
  });

  const spawned = await harness.client.sendRequest('session.spawn', {
    cwd: harness.directory,
    name: 'alpha',
  });

  const session = spawned['session'];

  invariant(
    typeof session === 'object' && session !== null && 'id' in session,
    'the spawn returned no session',
  );

  // 64 lines of 32 KiB each hold more than a socket buffer takes at once.
  const padding = 'x'.repeat(32 * 1024);

  await harness.sendHookLines(
    ...Array.from({ length: 64 }, (_, index) => ({
      atcId: session.id,
      event: 'Notification',
      payload: { index, padding },
    })),
  );

  await waitFor(() => {
    expect(seen).toHaveLength(64);
  });
});

test('it closes every client the daemon holds when it stops', async () => {
  const harness = await startTestDaemon();
  const outside = await openDaemonClient(harness.socketPath);

  registerTestCleanup(() => {
    outside.stop();
  });

  const closed = Promise.withResolvers<void>();

  outside.onClose = () => {
    closed.resolve();
  };

  await harness.stop();

  await expect(closed.promise).resolves.toBeUndefined();
});

test('it opens no main client when the config turns it off', async () => {
  const harness = await startTestDaemon({ mainClient: false });

  expect(harness.daemon.countClients()).toBe(0);
});

test('it throws on a read of the main client when a widened config turns it off', async () => {
  const config: NonNullable<Parameters<typeof startTestDaemon>[0]> = { mainClient: false };

  const harness = await startTestDaemon(config);

  expect(() => harness.client).toThrowWithMessage(
    Error,
    'the test daemon started without a main client',
  );
});

test('it opens no main client on restart when the config turns it off', async () => {
  const harness = await startTestDaemon({ mainClient: false });

  await harness.restart();

  expect(harness.daemon.countClients()).toBe(0);
});

test('it boots a new daemon with a new main client on restart', async () => {
  const harness = await startTestDaemon();

  const before = { daemon: harness.daemon, client: harness.client };

  await harness.restart();

  const listed = await harness.client.sendRequest('session.list');

  expect(harness.daemon).not.toBe(before.daemon);
  expect(harness.client).not.toBe(before.client);
  expect(listed).toStrictEqual({ sessions: [] });
});

test('it closes the clients of the replaced daemon on restart', async () => {
  const harness = await startTestDaemon();

  await harness.openClient();
  await harness.restart();

  expect(harness.daemon.countClients()).toBe(1);
});

test('it keeps the stored fleet across a restart', async () => {
  const harness = await startTestDaemon({
    options: () => ({ adapter: buildMockAgentAdapter() }),
  });

  const spawned = await harness.client.sendRequest('session.spawn', {
    cwd: harness.directory,
    name: 'alpha',
  });

  const session = spawned['session'];

  invariant(
    typeof session === 'object' && session !== null && 'id' in session,
    'the spawn returned no session',
  );

  await harness.client.sendRequest('session.kill', { session: session.id });
  await harness.restart();
  await harness.client.sendRequest('fleet.restore', { cols: 80, rows: 24 });

  const listed = await harness.client.sendRequest('session.list');

  expect(listed['sessions']).toPartiallyContain({ name: 'alpha' });
});

test("it boots the daemon on a copy of the run's migrated database", async () => {
  const directory = createTempDir('atc-marked-template-').path;
  const runTemplate = process.env['ATC_TEST_STATE_TEMPLATE'];
  const template = join(directory, 'template.db');

  invariant(runTemplate !== undefined, 'the test script exports no state template');
  copyFileSync(runTemplate, template);

  const store = await openTestStateStore(template);

  const stopStore = registerTestCleanup(() => store.stop());

  await store.writeLastUsedAgent(toAgentID('grok'));

  await stopStore();

  updateEnv('ATC_TEST_STATE_TEMPLATE', template);

  const harness = await startTestDaemon();
  const client = await openDaemonClient(harness.socketPath);

  registerTestCleanup(() => {
    client.stop();
  });

  const hello = await client.sendHello('atc/test');

  expect(hello['lastUsedAgent']).toBe('grok');
});

test('it boots on the state written while the daemon is stopped', async () => {
  const harness = await startTestDaemon({
    options: () => ({ adapter: buildMockAgentAdapter() }),
  });

  await harness.stop();

  const store = await openTestStateStore(harness.dbPath);

  registerTestCleanup(() => store.stop());

  await store.writeFleet([buildMockFleetEntry({ name: 'seeded', exited: true })]);
  await harness.restart();
  await harness.client.sendRequest('fleet.restore', { cols: 80, rows: 24 });

  const listed = await harness.client.sendRequest('session.list');

  expect(listed['sessions']).toPartiallyContain({ name: 'seeded' });
});

test('it boots with the options a restart gives', async () => {
  const harness = await startTestDaemon({
    options: () => ({ adapter: buildMockAgentAdapter() }),
  });

  await harness.restart(() => ({
    adapter: buildMockAgentAdapter(),
    adapters: [buildMockAgentAdapter({ id: 'grok' })],
  }));

  const listed = await harness.client.sendRequest('agents.list');

  expect(listed['agents']).toPartiallyContain({ id: 'grok' });
});

test('it stops the running daemon and removes its directory once disposed', async () => {
  const harness = await startTestDaemon();
  const outside = await openDaemonClient(harness.socketPath);

  registerTestCleanup(() => {
    outside.stop();
  });

  const closed = Promise.withResolvers<void>();

  outside.onClose = () => {
    closed.resolve();
  };

  await harness.dispose();

  await expect(closed.promise).resolves.toBeUndefined();

  expect(existsSync(harness.directory)).toBeFalse();
});

test('it stops the daemon a restart booted once disposed', async () => {
  const harness = await startTestDaemon();

  await harness.restart();

  const outside = await openDaemonClient(harness.socketPath);

  registerTestCleanup(() => {
    outside.stop();
  });

  const closed = Promise.withResolvers<void>();

  outside.onClose = () => {
    closed.resolve();
  };

  await harness.dispose();

  await expect(closed.promise).resolves.toBeUndefined();
});

test('it removes its directory when the daemon fails to boot', async () => {
  const dirs: string[] = [];

  await expect(
    startTestDaemon({
      options: (paths) => {
        dirs.push(paths.directory);

        return { listen: { host: '8.8.8.8', port: 0, tokenFile: join(paths.directory, 'tokens') } };
      },
    }),
  ).rejects.toMatchObject({ code: 'listen_refused' });

  expect(dirs).toSatisfyAll((directory: string) => !existsSync(directory));
  expect(dirs).toHaveLength(1);
});

test('it stops the daemon and removes its directory once the test finishes without a dispose', async () => {
  const harness = await startTestDaemon();

  const closes: string[] = [];

  // Cleanup hooks run in reverse order. Registering this one first makes it run after the harness
  // releases the daemon and after the client stops.
  onTestFinished(async () => {
    await waitFor(() => {
      expect(closes).toStrictEqual(['closed']);
    });

    expect(existsSync(harness.directory)).toBeFalse();
  });

  const outside = await openDaemonClient(harness.socketPath);

  onTestFinished(() => {
    outside.stop();
  });

  outside.onClose = () => {
    closes.push('closed');
  };
});
