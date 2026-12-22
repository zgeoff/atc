import { expect, test } from 'bun:test';
import { getRecord } from '@atc/core/test-utils/get-record';
import { buildMockAgentAdapter } from '@atc/plugin-api/test-utils/build-mock-agent-adapter';
import { buildMockTurnUsage } from '@atc/plugin-api/test-utils/build-mock-turn-usage';
import { buildMockFleetEntry } from '@atc/store/test-utils/build-mock-fleet-entry';
import { openTestStateStore } from '@atc/store/test-utils/open-test-state-store';
import { toAgentSessionID, toSessionID } from '@atcx/contract';
import { registerTestCleanup, waitFor } from '@zgeoff/testing';
import { buildMockExecutionTarget } from '../test-utils/build-mock-execution-target';
import { buildStubHeadlessTurns } from '../test-utils/build-stub-headless-turns';
import { buildStubMemoryProvider } from '../test-utils/build-stub-memory-provider';
import { buildTargetOptionsFromConfig } from '../test-utils/build-target-options-from-config';
import { startTestDaemon } from '../test-utils/start-test-daemon';
import type { TestDaemonConfig } from '../test-utils/start-test-daemon';
import { findExecutionRefusal } from './find-execution-refusal';

function setupTest() {
  const harnesses: string[] = [];
  const headless = buildStubHeadlessTurns();

  const providers = new Map([
    [
      'local-pty',
      (id: string) =>
        buildStubMemoryProvider({
          kind: 'local-pty',
          startProcess: headless.startProcess,
          onSpawn: () => {
            harnesses.push(id);
          },
        }),
    ],
  ]);

  return {
    adapter: buildMockAgentAdapter({ headless: headless.headless }),
    harnesses,
    headless,
    providers,
    startDaemon: <const Config extends TestDaemonConfig>(config: Config) =>
      startTestDaemon<Config>({ prefix: 'atc-daemon-targets-', ...config }),
  };
}

test('it finds no refusal for a spawn on a target whose provider can spawn', () => {
  const box = buildMockExecutionTarget({
    id: 'box',
    identity: 'local-pty:box',
    provider: buildStubMemoryProvider({ kind: 'local-pty' }),
  });

  const refusal = findExecutionRefusal(
    new Map([['box', box]]),
    [],
    { target: 'box', targetIdentity: 'local-pty:box' },
    'spawn',
  );

  expect(refusal).toBeNull();
});

test('it refuses a spawn to a target the config does not hold with unknown_target', () => {
  const refusal = findExecutionRefusal(
    new Map(),
    [],
    { target: 'nope', targetIdentity: null },
    'spawn',
  );

  expect(refusal).toMatchObject({ code: 'unknown_target', data: { target: 'nope' } });
});

test('it refuses a spawn to a target with no provider with target_unavailable', () => {
  const box = buildMockExecutionTarget({ id: 'box', kind: 'remote-vm', provider: null });

  const refusal = findExecutionRefusal(
    new Map([['box', box]]),
    [],
    { target: 'box', targetIdentity: null },
    'spawn',
  );

  expect(refusal).toMatchObject({
    code: 'target_unavailable',
    data: { target: 'box', provider: 'remote-vm' },
  });
});

test('it refuses a spawn to a target whose identity changed with target_changed', () => {
  const box = buildMockExecutionTarget({
    id: 'box',
    identity: 'local-pty:now',
    provider: buildStubMemoryProvider({ kind: 'local-pty' }),
  });

  const refusal = findExecutionRefusal(
    new Map([['box', box]]),
    [],
    { target: 'box', targetIdentity: 'local-pty:was' },
    'spawn',
  );

  expect(refusal).toMatchObject({
    code: 'target_changed',
    data: { target: 'box', boundIdentity: 'local-pty:was', currentIdentity: 'local-pty:now' },
  });
});

test('it refuses a spawn to a target the config marks malformed with target_config_invalid', () => {
  const refusal = findExecutionRefusal(
    new Map(),
    [{ scope: 'target', target: 'box', problem: 'box needs a provider' }],
    { target: 'box', targetIdentity: null },
    'spawn',
  );

  expect(refusal).toMatchObject({
    code: 'target_config_invalid',
    data: { target: 'box', problem: 'box needs a provider' },
  });
});

test('it refuses a spawn without a target when no default target exists', () => {
  const refusal = findExecutionRefusal(
    new Map(),
    [],
    { target: null, targetIdentity: null },
    'spawn',
  );

  expect(refusal).toMatchObject({
    code: 'target_config_invalid',
    data: { problem: 'the targets map holds no local target and no defaultTarget is set' },
  });
});

test('it spawns a session on the target the spawn names and records it in the fleet', async () => {
  const ctx = setupTest();

  const daemon = await ctx.startDaemon({
    prefix: 'atc-daemon-targets-',
    options: () => ({
      adapter: ctx.adapter,
      ejectSettleMs: 0,
      ...buildTargetOptionsFromConfig(
        {
          targets: { local: { provider: 'local-pty' }, box: { provider: 'local-pty', size: 2 } },
        },
        ctx.providers,
      ),
    }),
  });

  const spawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    target: 'box',
  });

  const session = getRecord(spawned, 'session');

  const stored = await waitFor(async () => {
    const listed = await daemon.client.sendRequest('fleet.list');

    expect(listed['fleet']).toBeArrayOfSize(1);

    return listed;
  });

  expect(session['locator']).toStrictEqual({ daemonID: expect.toBeString(), targetID: 'box' });
  expect(ctx.harnesses).toStrictEqual(['box']);

  expect(stored).toMatchObject({
    fleet: [
      {
        sessionID: session['id'],
        target: 'box',

        targetIdentity: 'local-pty:7028e13f78f6f7ad',
      },
    ],
  });
});

test('it spawns a session without a target on the local target when the config sets no targets', async () => {
  const ctx = setupTest();

  const daemon = await ctx.startDaemon({
    prefix: 'atc-daemon-targets-',
    options: () => ({
      adapter: ctx.adapter,
      ejectSettleMs: 0,
      ...buildTargetOptionsFromConfig({}, ctx.providers),
    }),
  });

  const spawned = await daemon.client.sendRequest('session.spawn', { cwd: daemon.directory });

  expect(getRecord(spawned, 'session')['locator']).toStrictEqual({
    daemonID: expect.toBeString(),
    targetID: 'local',
  });

  expect(ctx.harnesses).toStrictEqual(['local']);
});

test('it refuses a spawn to a target this daemon has no provider for with target_unavailable', async () => {
  const ctx = setupTest();

  const daemon = await ctx.startDaemon({
    prefix: 'atc-daemon-targets-',
    options: () => ({
      adapter: ctx.adapter,
      ejectSettleMs: 0,
      ...buildTargetOptionsFromConfig(
        {
          targets: { local: { provider: 'local-pty' }, box: { provider: 'remote-vm' } },
        },
        ctx.providers,
      ),
    }),
  });

  const spawn = daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    target: 'box',
  });

  await expect(spawn).rejects.toMatchObject({
    code: 'target_unavailable',
    data: { target: 'box', provider: 'remote-vm' },
  });

  await expect(daemon.client.sendRequest('session.list')).resolves.toStrictEqual({ sessions: [] });

  expect(ctx.harnesses).toStrictEqual([]);
});

test('it refuses a spawn to the local target when the targets map leaves it out', async () => {
  const ctx = setupTest();

  const daemon = await ctx.startDaemon({
    prefix: 'atc-daemon-targets-',
    options: () => ({
      adapter: ctx.adapter,
      ejectSettleMs: 0,
      ...buildTargetOptionsFromConfig(
        { targets: { box: { provider: 'local-pty' } } },
        ctx.providers,
      ),
    }),
  });

  const spawn = daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    target: 'local',
  });

  await expect(spawn).rejects.toMatchObject({ code: 'unknown_target' });

  expect(ctx.harnesses).toStrictEqual([]);
});

test('it refuses a spawn without a target, and starts no terminal, for a malformed targets map', async () => {
  const ctx = setupTest();

  const daemon = await ctx.startDaemon({
    prefix: 'atc-daemon-targets-',
    options: () => ({
      adapter: ctx.adapter,
      ejectSettleMs: 0,
      ...buildTargetOptionsFromConfig({ targets: ['local'] }, ctx.providers),
    }),
  });

  const spawn = daemon.client.sendRequest('session.spawn', { cwd: daemon.directory });

  await expect(spawn).rejects.toMatchObject({
    code: 'target_config_invalid',
    data: { problem: 'targets must be a non-empty object of named targets' },
  });

  await expect(daemon.client.sendRequest('session.list')).resolves.toStrictEqual({ sessions: [] });

  expect(ctx.harnesses).toStrictEqual([]);
});

test('it refuses a spawn to local, and starts no terminal, for a malformed targets map', async () => {
  const ctx = setupTest();

  const daemon = await ctx.startDaemon({
    prefix: 'atc-daemon-targets-',
    options: () => ({
      adapter: ctx.adapter,
      ejectSettleMs: 0,
      ...buildTargetOptionsFromConfig({ targets: 'local' }, ctx.providers),
    }),
  });

  const spawn = daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    target: 'local',
  });

  await expect(spawn).rejects.toMatchObject({
    code: 'target_config_invalid',
    data: { target: 'local' },
  });

  expect(ctx.harnesses).toStrictEqual([]);
});

test('it refuses a spawn to a malformed target entry', async () => {
  const ctx = setupTest();

  const daemon = await ctx.startDaemon({
    prefix: 'atc-daemon-targets-',
    options: () => ({
      adapter: ctx.adapter,
      ejectSettleMs: 0,
      ...buildTargetOptionsFromConfig(
        {
          targets: { local: { provider: 'local-pty' }, box: { image: 'dev' } },
        },
        ctx.providers,
      ),
    }),
  });

  const spawn = daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    target: 'box',
  });

  await expect(spawn).rejects.toMatchObject({
    code: 'target_config_invalid',
    data: { target: 'box' },
  });

  expect(ctx.harnesses).toStrictEqual([]);
});

test('it spawns on a well-formed target beside a malformed target entry', async () => {
  const ctx = setupTest();

  const daemon = await ctx.startDaemon({
    prefix: 'atc-daemon-targets-',
    options: () => ({
      adapter: ctx.adapter,
      ejectSettleMs: 0,
      ...buildTargetOptionsFromConfig(
        {
          targets: { local: { provider: 'local-pty' }, box: { image: 'dev' } },
        },
        ctx.providers,
      ),
    }),
  });

  const spawned = await daemon.client.sendRequest('session.spawn', { cwd: daemon.directory });

  expect(getRecord(spawned, 'session')['locator']).toStrictEqual({
    daemonID: expect.toBeString(),
    targetID: 'local',
  });

  expect(ctx.harnesses).toStrictEqual(['local']);
});

test('it refuses a spawn without a target, and starts no terminal, for an unknown defaultTarget', async () => {
  const ctx = setupTest();

  const daemon = await ctx.startDaemon({
    prefix: 'atc-daemon-targets-',
    options: () => ({
      adapter: ctx.adapter,
      ejectSettleMs: 0,
      ...buildTargetOptionsFromConfig(
        {
          targets: { local: { provider: 'local-pty' } },
          defaultTarget: 'gone',
        },
        ctx.providers,
      ),
    }),
  });

  const spawn = daemon.client.sendRequest('session.spawn', { cwd: daemon.directory });

  await expect(spawn).rejects.toMatchObject({
    code: 'target_config_invalid',
    data: { problem: 'defaultTarget: matches no well-formed target in targets' },
  });

  expect(ctx.harnesses).toStrictEqual([]);
});

test('it lists each target and each config error', async () => {
  const ctx = setupTest();

  const daemon = await ctx.startDaemon({
    prefix: 'atc-daemon-targets-',
    options: () => ({
      adapter: ctx.adapter,
      ejectSettleMs: 0,
      ...buildTargetOptionsFromConfig(
        {
          targets: { local: { provider: 'local-pty' }, box: { provider: 'remote-vm' }, bad: 3 },
          defaultTarget: 'box',
        },
        ctx.providers,
      ),
    }),
  });

  const listed = await daemon.client.sendRequest('agents.list');

  expect({
    targets: listed['targets'],
    spawnDefaults: listed['spawnDefaults'],
    targetErrors: listed['targetErrors'],
  }).toStrictEqual({
    targets: [
      {
        id: 'local',
        provider: 'local-pty',

        // The kind, then the first 16 hex digits of sha256('{}').
        identity: 'local-pty:44136fa355b3678a',
        available: true,
        remote: false,
        default: false,
        capabilities: {
          spawn: true,
          attach: true,
          input: true,
          resize: true,
          kill: true,
          relay: false,
          transfer: true,
          run: true,
          headless: true,
          suspend: false,
          destroy: false,
        },
        brokerAuth: false,
      },
      {
        id: 'box',
        provider: 'remote-vm',
        identity: 'remote-vm:44136fa355b3678a',
        available: false,
        remote: false,
        default: true,
        capabilities: {
          spawn: false,
          attach: false,
          input: false,
          resize: false,
          kill: false,
          relay: false,
          transfer: false,
          run: false,
          headless: false,
          suspend: false,
          destroy: false,
        },
        brokerAuth: false,
      },
    ],
    spawnDefaults: { agent: 'claude', target: 'box' },
    targetErrors: [
      {
        scope: 'target',
        target: 'bad',
        problem: 'target "bad" must be an object with a non-empty string provider',
      },
    ],
  });
});

// Each digest is the first 16 hex digits of sha256('{}').
test.each([
  [
    'removed from the config',
    'local-pty:44136fa355b3678a',
    { local: { provider: 'local-pty' } },
    'unknown_target',
  ],
  [
    'left without a provider',
    'remote-vm:44136fa355b3678a',
    { local: { provider: 'local-pty' }, box: { provider: 'remote-vm' } },
    'target_unavailable',
  ],
  [
    'malformed in the config',
    'local-pty:44136fa355b3678a',
    { local: { provider: 'local-pty' }, box: { image: 'dev' } },
    'target_config_invalid',
  ],
])(
  'it refuses input to a restored headless session whose target was %s, without running it',
  async (_label, boundIdentity, targets, code) => {
    const ctx = setupTest();

    const daemon = await ctx.startDaemon({
      prefix: 'atc-daemon-targets-',
      options: async (paths) => {
        const store = await openTestStateStore(paths.dbPath);

        const stopStore = registerTestCleanup(() => store.stop());

        await store.writeFleet([
          buildMockFleetEntry({
            sessionID: toSessionID('s-box'),
            cwd: paths.directory,
            agentSessionID: toAgentSessionID('a-box'),
            target: 'box',
            targetIdentity: boundIdentity,
          }),
        ]);

        await stopStore();

        return {
          adapter: ctx.adapter,
          ejectSettleMs: 0,
          ...buildTargetOptionsFromConfig({ targets }, ctx.providers),
        };
      },
    });

    await daemon.client.sendRequest('fleet.restore', { cols: 80, rows: 24 });

    const input = daemon.client.sendRequest('session.input', { session: 's-box', data: 'go\r' });

    await expect(input).rejects.toMatchObject({ code, data: { target: 'box' } });

    expect(ctx.headless.turns).toStrictEqual([]);
    expect(ctx.harnesses).toStrictEqual([]);
  },
);

test('it refuses input to a restored headless session on local once the targets map turns local off', async () => {
  const ctx = setupTest();

  const daemon = await ctx.startDaemon({
    prefix: 'atc-daemon-targets-',
    options: async (paths) => {
      const store = await openTestStateStore(paths.dbPath);

      const stopStore = registerTestCleanup(() => store.stop());

      await store.writeFleet([
        buildMockFleetEntry({
          sessionID: toSessionID('s-old'),
          cwd: paths.directory,
          agentSessionID: toAgentSessionID('a-old'),
        }),
      ]);

      await stopStore();

      return {
        adapter: ctx.adapter,
        ejectSettleMs: 0,
        ...buildTargetOptionsFromConfig(
          { targets: { box: { provider: 'local-pty' } } },
          ctx.providers,
        ),
      };
    },
  });

  await daemon.client.sendRequest('fleet.restore', { cols: 80, rows: 24 });

  const input = daemon.client.sendRequest('session.input', { session: 's-old', data: 'go\r' });

  await expect(input).rejects.toMatchObject({ code: 'unknown_target', data: { target: 'local' } });

  expect(ctx.headless.turns).toStrictEqual([]);
  expect(ctx.harnesses).toStrictEqual([]);
});

test('it refuses input to a restored headless session whose provider runs no headless turns, without running it', async () => {
  const ctx = setupTest();

  const providers = new Map([
    ...ctx.providers,
    [
      'no-headless',
      (id: string) =>
        buildStubMemoryProvider({
          kind: 'no-headless',
          capabilities: { spawn: false, headless: false },
          onSpawn: () => {
            ctx.harnesses.push(id);
          },
        }),
    ],
  ]);

  const daemon = await ctx.startDaemon({
    prefix: 'atc-daemon-targets-',
    options: async (paths) => {
      const store = await openTestStateStore(paths.dbPath);

      const stopStore = registerTestCleanup(() => store.stop());

      await store.writeFleet([
        buildMockFleetEntry({
          sessionID: toSessionID('s-box'),
          cwd: paths.directory,
          agentSessionID: toAgentSessionID('a-box'),
          target: 'box',

          targetIdentity: 'no-headless:44136fa355b3678a',
        }),
      ]);

      await stopStore();

      return {
        adapter: ctx.adapter,
        ejectSettleMs: 0,
        ...buildTargetOptionsFromConfig(
          {
            targets: { local: { provider: 'local-pty' }, box: { provider: 'no-headless' } },
          },
          providers,
        ),
      };
    },
  });

  await daemon.client.sendRequest('fleet.restore', { cols: 80, rows: 24 });

  const input = daemon.client.sendRequest('session.input', { session: 's-box', data: 'go\r' });

  await expect(input).rejects.toMatchObject({
    code: 'unsupported_operation',
    data: { provider: 'no-headless', capability: 'headless' },
  });

  expect(ctx.headless.turns).toStrictEqual([]);
});

test('it refuses input to a killed headless session on a working target, without running it', async () => {
  const ctx = setupTest();

  const daemon = await ctx.startDaemon({
    prefix: 'atc-daemon-targets-',
    options: async (paths) => {
      const store = await openTestStateStore(paths.dbPath);

      const stopStore = registerTestCleanup(() => store.stop());

      await store.writeFleet([
        buildMockFleetEntry({
          sessionID: toSessionID('s-old'),
          cwd: paths.directory,
          agentSessionID: toAgentSessionID('a-old'),
          exited: true,
        }),
      ]);

      await stopStore();

      return {
        adapter: ctx.adapter,
        ejectSettleMs: 0,
        ...buildTargetOptionsFromConfig({}, ctx.providers),
      };
    },
  });

  await daemon.client.sendRequest('fleet.restore', { cols: 80, rows: 24 });

  const input = daemon.client.sendRequest('session.input', { session: 's-old', data: 'go\r' });

  await expect(input).rejects.toMatchObject({ code: 'session_dead' });

  expect(ctx.headless.turns).toStrictEqual([]);
});

test('it runs a local headless turn through a process once per request', async () => {
  const ctx = setupTest();

  const daemon = await ctx.startDaemon({
    prefix: 'atc-daemon-targets-',
    options: () => ({
      adapter: ctx.adapter,
      ejectSettleMs: 0,
      ...buildTargetOptionsFromConfig({}, ctx.providers),
    }),
  });

  const spawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    resume: 'a-1',
  });

  const id = getRecord(spawned, 'session')['id'];

  await daemon.client.sendRequest('session.eject', { session: id, prompt: 'carry on' });

  const first = await ctx.headless.waitForTurn(0);

  first.writeReading({
    kind: 'end',
    end: {
      kind: 'result',
      result: 'finished: carry on',
      output: null,
      usage: buildMockTurnUsage(),
    },
  });

  first.exit(0);

  await waitFor(async () => {
    const listed = await daemon.client.sendRequest('session.list');

    expect(listed).toMatchObject({ sessions: [{ id, state: 'done' }] });
  });

  await daemon.client.sendRequest('session.input', { session: id, data: 'next step\n' });

  const second = await ctx.headless.waitForTurn(1);

  second.writeReading({
    kind: 'end',
    end: {
      kind: 'result',
      result: 'finished: next step',
      output: null,
      usage: buildMockTurnUsage(),
    },
  });

  second.exit(0);

  await waitFor(async () => {
    const listed = await daemon.client.sendRequest('session.list');

    expect(listed).toMatchObject({ sessions: [{ id, lastMsg: 'finished: next step' }] });
  });

  expect(ctx.headless.turns.map((run) => run.request.prompt)).toStrictEqual([
    'carry on',
    'next step',
  ]);
});

test.each([
  ['another provider', { provider: 'no-headless' }],
  ['other options', { provider: 'local-pty', image: 'ci' }],
])(
  'it refuses input to a session whose target name now holds %s, without running it',
  async (_label, changed) => {
    const ctx = setupTest();

    const providers = new Map([
      ...ctx.providers,
      [
        'no-headless',
        (id: string) =>
          buildStubMemoryProvider({
            kind: 'no-headless',
            capabilities: { spawn: false, headless: false },
            onSpawn: () => {
              ctx.harnesses.push(id);
            },
          }),
      ],
    ]);

    const daemon = await ctx.startDaemon({
      prefix: 'atc-daemon-targets-',
      options: () => ({
        adapter: ctx.adapter,
        ejectSettleMs: 0,
        ...buildTargetOptionsFromConfig(
          {
            targets: { local: { provider: 'local-pty' }, box: { provider: 'local-pty' } },
          },
          providers,
        ),
      }),
    });

    const spawned = await daemon.client.sendRequest('session.spawn', {
      cwd: daemon.directory,
      target: 'box',
      resume: 'a-box',
    });

    const id = getRecord(spawned, 'session')['id'];

    await daemon.client.sendRequest('session.eject', { session: id, prompt: 'carry on' });

    const turn = await ctx.headless.waitForTurn(0);

    turn.writeReading({
      kind: 'end',
      end: {
        kind: 'result',
        result: 'finished: carry on',
        output: null,
        usage: buildMockTurnUsage(),
      },
    });

    turn.exit(0);

    await waitFor(async () => {
      const listed = await daemon.client.sendRequest('session.list');

      expect(listed).toMatchObject({ sessions: [{ id, state: 'done' }] });
    });

    await daemon.restart(() => ({
      adapter: ctx.adapter,
      ejectSettleMs: 0,
      ...buildTargetOptionsFromConfig(
        { targets: { local: { provider: 'local-pty' }, box: changed } },
        providers,
      ),
    }));

    await daemon.client.sendRequest('fleet.restore', { cols: 80, rows: 24 });

    const input = daemon.client.sendRequest('session.input', { session: id, data: 'go\r' });

    await expect(input).rejects.toMatchObject({ code: 'target_changed', data: { target: 'box' } });

    expect(ctx.headless.turns.map((run) => run.request.prompt)).toStrictEqual(['carry on']);
    expect(ctx.harnesses).toStrictEqual(['box']);
  },
);

test.each([
  ['another provider', { provider: 'no-headless' }],
  ['other options', { provider: 'local-pty', image: 'ci' }],
])(
  'it refuses to resume a session whose target name now holds %s, starting no terminal',
  async (_label, changed) => {
    const ctx = setupTest();

    const providers = new Map([
      ...ctx.providers,
      [
        'no-headless',
        (id: string) =>
          buildStubMemoryProvider({
            kind: 'no-headless',
            capabilities: { spawn: false, headless: false },
            onSpawn: () => {
              ctx.harnesses.push(id);
            },
          }),
      ],
    ]);

    const daemon = await ctx.startDaemon({
      prefix: 'atc-daemon-targets-',
      options: () => ({
        adapter: ctx.adapter,
        ejectSettleMs: 0,
        ...buildTargetOptionsFromConfig(
          {
            targets: { local: { provider: 'local-pty' }, box: { provider: 'local-pty' } },
          },
          providers,
        ),
      }),
    });

    const spawned = await daemon.client.sendRequest('session.spawn', {
      cwd: daemon.directory,
      target: 'box',
      resume: 'a-box',
    });

    const id = getRecord(spawned, 'session')['id'];

    await daemon.client.sendRequest('session.eject', { session: id, prompt: 'carry on' });

    const turn = await ctx.headless.waitForTurn(0);

    turn.writeReading({
      kind: 'end',
      end: {
        kind: 'result',
        result: 'finished: carry on',
        output: null,
        usage: buildMockTurnUsage(),
      },
    });

    turn.exit(0);

    await waitFor(async () => {
      const listed = await daemon.client.sendRequest('session.list');

      expect(listed).toMatchObject({ sessions: [{ id, state: 'done' }] });
    });

    await daemon.restart(() => ({
      adapter: ctx.adapter,
      ejectSettleMs: 0,
      ...buildTargetOptionsFromConfig(
        { targets: { local: { provider: 'local-pty' }, box: changed } },
        providers,
      ),
    }));

    await daemon.client.sendRequest('fleet.restore', { cols: 80, rows: 24 });

    const adopt = daemon.client.sendRequest('session.adopt', { session: id, cols: 80, rows: 24 });

    await expect(adopt).rejects.toMatchObject({ code: 'target_changed', data: { target: 'box' } });

    expect(ctx.harnesses).toStrictEqual(['box']);
  },
);

test.each([
  ['another provider', { provider: 'no-headless' }],
  ['other options', { provider: 'local-pty', image: 'ci' }],
])(
  'it leaves a session whose target name now holds %s dead on a restore',
  async (_label, changed) => {
    const ctx = setupTest();

    const providers = new Map([
      ...ctx.providers,
      [
        'no-headless',
        (id: string) =>
          buildStubMemoryProvider({
            kind: 'no-headless',
            capabilities: { spawn: false, headless: false },
            onSpawn: () => {
              ctx.harnesses.push(id);
            },
          }),
      ],
    ]);

    const daemon = await ctx.startDaemon({
      prefix: 'atc-daemon-targets-',
      options: () => ({
        adapter: ctx.adapter,
        ejectSettleMs: 0,
        ...buildTargetOptionsFromConfig(
          {
            targets: { local: { provider: 'local-pty' }, box: { provider: 'local-pty' } },
          },
          providers,
        ),
      }),
    });

    const spawned = await daemon.client.sendRequest('session.spawn', {
      cwd: daemon.directory,
      target: 'box',
      resume: 'a-box',
    });

    const id = getRecord(spawned, 'session')['id'];

    await daemon.client.sendRequest('session.eject', { session: id, prompt: 'carry on' });

    const turn = await ctx.headless.waitForTurn(0);

    turn.writeReading({
      kind: 'end',
      end: {
        kind: 'result',
        result: 'finished: carry on',
        output: null,
        usage: buildMockTurnUsage(),
      },
    });

    turn.exit(0);

    await waitFor(async () => {
      const listed = await daemon.client.sendRequest('session.list');

      expect(listed).toMatchObject({ sessions: [{ id, state: 'done' }] });
    });

    await daemon.restart(() => ({
      adapter: ctx.adapter,
      ejectSettleMs: 0,
      ...buildTargetOptionsFromConfig(
        { targets: { local: { provider: 'local-pty' }, box: changed } },
        providers,
      ),
    }));

    await daemon.client.sendRequest('fleet.restore', { cols: 80, rows: 24 });

    const listed = await daemon.client.sendRequest('session.list');

    expect(listed).toMatchObject({
      sessions: [{ id, lastMsg: "target 'box' changed", alive: false }],
    });

    expect(ctx.harnesses).toStrictEqual(['box']);
  },
);

test('it revives a session on its target after a restart with the config unchanged', async () => {
  const ctx = setupTest();

  const daemon = await ctx.startDaemon({
    prefix: 'atc-daemon-targets-',
    options: () => ({
      adapter: ctx.adapter,
      ejectSettleMs: 0,
      ...buildTargetOptionsFromConfig(
        {
          targets: { local: { provider: 'local-pty' }, box: { provider: 'local-pty' } },
        },
        ctx.providers,
      ),
    }),
  });

  const spawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    target: 'box',
    resume: 'a-box',
  });

  const id = getRecord(spawned, 'session')['id'];

  await waitFor(async () => {
    const stored = await daemon.client.sendRequest('fleet.list');

    expect(stored).toMatchObject({ fleet: [{ sessionID: id, agentSessionID: 'a-box' }] });
  });

  await daemon.restart(() => ({
    adapter: ctx.adapter,
    ejectSettleMs: 0,
    ...buildTargetOptionsFromConfig(
      {
        targets: { local: { provider: 'local-pty' }, box: { provider: 'local-pty' } },
      },
      ctx.providers,
    ),
  }));

  await daemon.client.sendRequest('fleet.restore', { cols: 80, rows: 24 });

  const listed = await daemon.client.sendRequest('session.list');

  expect(listed).toMatchObject({ sessions: [{ id, alive: true, locator: { targetID: 'box' } }] });
  expect(ctx.harnesses).toStrictEqual(['box', 'box']);
});

test('it spawns a new session on the default a restart changed', async () => {
  const ctx = setupTest();

  const daemon = await ctx.startDaemon({
    prefix: 'atc-daemon-targets-',
    options: () => ({
      adapter: ctx.adapter,
      ejectSettleMs: 0,
      ...buildTargetOptionsFromConfig(
        {
          targets: { local: { provider: 'local-pty' }, box: { provider: 'local-pty' } },
          defaultTarget: 'local',
        },
        ctx.providers,
      ),
    }),
  });

  const spawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    resume: 'a-old',
  });

  const oldID = getRecord(spawned, 'session')['id'];

  await waitFor(async () => {
    const stored = await daemon.client.sendRequest('fleet.list');

    expect(stored).toMatchObject({ fleet: [{ sessionID: oldID, agentSessionID: 'a-old' }] });
  });

  await daemon.restart(() => ({
    adapter: ctx.adapter,
    ejectSettleMs: 0,
    ...buildTargetOptionsFromConfig(
      {
        targets: { local: { provider: 'local-pty' }, box: { provider: 'local-pty' } },
        defaultTarget: 'box',
      },
      ctx.providers,
    ),
  }));

  await daemon.client.sendRequest('fleet.restore', { cols: 80, rows: 24 });

  const fresh = await daemon.client.sendRequest('session.spawn', { cwd: daemon.directory });

  expect(getRecord(fresh, 'session')['locator']).toStrictEqual({
    daemonID: expect.toBeString(),
    targetID: 'box',
  });

  expect(ctx.harnesses).toStrictEqual(['local', 'local', 'box']);
});

test('it keeps a restored session on its target after a restart changed the default', async () => {
  const ctx = setupTest();

  const daemon = await ctx.startDaemon({
    prefix: 'atc-daemon-targets-',
    options: () => ({
      adapter: ctx.adapter,
      ejectSettleMs: 0,
      ...buildTargetOptionsFromConfig(
        {
          targets: { local: { provider: 'local-pty' }, box: { provider: 'local-pty' } },
          defaultTarget: 'local',
        },
        ctx.providers,
      ),
    }),
  });

  const spawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    resume: 'a-old',
  });

  const oldID = getRecord(spawned, 'session')['id'];

  await waitFor(async () => {
    const stored = await daemon.client.sendRequest('fleet.list');

    expect(stored).toMatchObject({ fleet: [{ sessionID: oldID, agentSessionID: 'a-old' }] });
  });

  await daemon.restart(() => ({
    adapter: ctx.adapter,
    ejectSettleMs: 0,
    ...buildTargetOptionsFromConfig(
      {
        targets: { local: { provider: 'local-pty' }, box: { provider: 'local-pty' } },
        defaultTarget: 'box',
      },
      ctx.providers,
    ),
  }));

  await daemon.client.sendRequest('fleet.restore', { cols: 80, rows: 24 });

  const old = await daemon.client.sendRequest('session.get', { session: oldID });

  expect(old).toMatchObject({ session: { alive: true, locator: { targetID: 'local' } } });
  expect(ctx.harnesses).toStrictEqual(['local', 'local']);
});

test('it revives a restored session without a stored target on the implicit local target', async () => {
  const ctx = setupTest();

  const daemon = await ctx.startDaemon({
    prefix: 'atc-daemon-targets-',
    options: async (paths) => {
      const store = await openTestStateStore(paths.dbPath);

      const stopStore = registerTestCleanup(() => store.stop());

      await store.writeFleet([
        buildMockFleetEntry({
          sessionID: toSessionID('s-old'),
          cwd: paths.directory,
          agentSessionID: toAgentSessionID('a-old'),
        }),
      ]);

      await stopStore();

      return {
        adapter: ctx.adapter,
        ejectSettleMs: 0,
        ...buildTargetOptionsFromConfig({}, ctx.providers),
      };
    },
  });

  await daemon.client.sendRequest('fleet.restore', { cols: 80, rows: 24 });

  const listed = await daemon.client.sendRequest('session.list');

  expect(listed).toMatchObject({
    sessions: [{ id: 's-old', alive: true, locator: { targetID: 'local' } }],
  });

  expect(ctx.harnesses).toStrictEqual(['local']);
});
