import { expect, mock, test } from 'bun:test';
import { join } from 'node:path';
import type { AgentAdapter } from '@atc/plugin-api';
import { buildMockAgentAdapter } from '@atc/plugin-api/test-utils/build-mock-agent-adapter';
import type { AdapterEvent } from '@atc/protocol';
import { buildTargetIdentity, createStateStore } from '@atc/store';
import { buildMockFleetEntry } from '@atc/store/test-utils/build-mock-fleet-entry';
import { createMigratedStateDB } from '@atc/store/test-utils/create-migrated-state-db';
import { toAgentSessionID, toSessionID } from '@atcx/contract';
import { registerTestCleanup, waitFor } from '@zgeoff/testing';
import { createTempDir } from '@zgeoff/testing/fs';
import invariant from 'tiny-invariant';
import { buildMockExecutionTarget } from '../test-utils/build-mock-execution-target';
import { buildStubLog } from '../test-utils/build-stub-log';
import { buildStubMemoryProvider } from '../test-utils/build-stub-memory-provider';
import { createSessionManager } from './create-session-manager';
import type { Session } from './session';
import type { SessionEventKind } from './session-event-kind';

async function setupTest() {
  const temporaryDirectory = createTempDir('atc-sessions-');
  const dbPath = join(temporaryDirectory.path, 'state.db');

  createMigratedStateDB(dbPath);

  const store = await createStateStore(dbPath);

  registerTestCleanup(() => store.stop());

  const local = buildStubMemoryProvider({ kind: 'local-pty' });
  const recorder = buildStubLog();

  const startSessionEnd = async () => {
    const manager = createSessionManager({
      legacyBrokerPlaceholders: [],
      fallback: buildMockAgentAdapter(),
      store,
      statusPath: join(temporaryDirectory.path, 'status.json'),
      adapters: [],
      targets: [
        buildMockExecutionTarget({
          id: 'local',
          kind: 'local-pty',
          identity: buildTargetIdentity('local-pty', {}),
          provider: local,
        }),
      ],
    });

    registerTestCleanup(() => {
      manager.detachAll();
    });

    manager.log = recorder.log;

    const session = await manager.spawn({
      cwd: temporaryDirectory.path,
      name: 'worker',
      prompt: '',
      cols: 80,
      rows: 24,
    });

    const [harness] = local.harnesses;

    invariant(harness !== undefined);

    const readLifecycle = () =>
      manager.collectDescriptors().find((descriptor) => descriptor.id === session.id)?.lifecycle;

    return { manager, session, harness, readLifecycle };
  };

  return {
    directory: temporaryDirectory.path,
    statusPath: join(temporaryDirectory.path, 'status.json'),
    store,
    local,
    log: recorder.log,
    startSessionEnd,
  };
}

test('it pins a sub-session on its own and leaves its parent unpinned', async () => {
  const ctx = await setupTest();

  const manager = createSessionManager({
    legacyBrokerPlaceholders: [],
    fallback: buildMockAgentAdapter(),
    store: ctx.store,
    statusPath: ctx.statusPath,
    adapters: [],
    targets: [
      buildMockExecutionTarget({
        id: 'local',
        kind: 'local-pty',
        identity: buildTargetIdentity('local-pty', {}),
        provider: ctx.local,
      }),
    ],
  });

  registerTestCleanup(() => {
    manager.detachAll();
  });

  manager.log = ctx.log;

  const parent = manager.restore(
    buildMockFleetEntry({
      sessionID: toSessionID('s-c-parent'),
      name: 'wrangler',
      cwd: '/work/proj',
      agentSessionID: toAgentSessionID('c-parent'),
      agent: 'claude',
    }),
  );

  const child = manager.restore(
    buildMockFleetEntry({
      sessionID: toSessionID('s-c-child'),
      name: 'worker',
      cwd: '/work/proj',
      agentSessionID: toAgentSessionID('c-child'),
      agent: 'claude',
      parent: toSessionID('s-c-parent'),
    }),
  );

  const pinned = manager.updateSession(child.id, { pinned: true });

  expect(pinned).toBeTrue();
  expect(child.pinned).toBeTrue();
  expect(parent.pinned).toBeFalse();
});

test("it refuses to pin a sub-session that runs in its parent's host and leaves it unpinned", async () => {
  const ctx = await setupTest();

  const manager = createSessionManager({
    legacyBrokerPlaceholders: [],
    fallback: buildMockAgentAdapter(),
    store: ctx.store,
    statusPath: ctx.statusPath,
    adapters: [],
    targets: [
      buildMockExecutionTarget({
        id: 'local',
        kind: 'local-pty',
        identity: buildTargetIdentity('local-pty', {}),
        provider: ctx.local,
      }),
    ],
  });

  registerTestCleanup(() => {
    manager.detachAll();
  });

  manager.log = ctx.log;

  manager.restore(
    buildMockFleetEntry({
      sessionID: toSessionID('s-c-parent'),
      name: 'wrangler',
      cwd: '/work/proj',
      agentSessionID: toAgentSessionID('c-parent'),
      agent: 'claude',
    }),
  );

  const child = manager.restore(
    buildMockFleetEntry({
      sessionID: toSessionID('s-c-child'),
      name: 'worker',
      cwd: '/work/proj',
      agentSessionID: toAgentSessionID('c-child'),
      agent: 'claude',
      parent: toSessionID('s-c-parent'),
      hostKey: toSessionID('s-c-parent'),
    }),
  );

  const pinned = manager.updateSession(child.id, { pinned: true });

  expect(pinned).toBe('shared_host');
  expect(child.pinned).toBeFalse();
});

test('it detaches a sub-session and leaves its former parent pinned', async () => {
  const ctx = await setupTest();

  const manager = createSessionManager({
    legacyBrokerPlaceholders: [],
    fallback: buildMockAgentAdapter(),
    store: ctx.store,
    statusPath: ctx.statusPath,
    adapters: [],
    targets: [
      buildMockExecutionTarget({
        id: 'local',
        kind: 'local-pty',
        identity: buildTargetIdentity('local-pty', {}),
        provider: ctx.local,
      }),
    ],
  });

  registerTestCleanup(() => {
    manager.detachAll();
  });

  manager.log = ctx.log;

  const parent = manager.restore(
    buildMockFleetEntry({
      sessionID: toSessionID('s-c-parent'),
      name: 'wrangler',
      cwd: '/work/proj',
      agentSessionID: toAgentSessionID('c-parent'),
      agent: 'claude',
      pinned: true,
    }),
  );

  const child = manager.restore(
    buildMockFleetEntry({
      sessionID: toSessionID('s-c-child'),
      name: 'worker',
      cwd: '/work/proj',
      agentSessionID: toAgentSessionID('c-child'),
      agent: 'claude',
      parent: toSessionID('s-c-parent'),
    }),
  );

  const detached = manager.updateSession(child.id, { parent: null });

  expect(detached).toBeTrue();
  expect(child.parent).toBeNull();
  expect(child.pinned).toBeFalse();
  expect(parent.pinned).toBeTrue();
});

test("it refuses to detach a sub-session that runs in its parent's host and leaves it under the parent", async () => {
  const ctx = await setupTest();

  const manager = createSessionManager({
    legacyBrokerPlaceholders: [],
    fallback: buildMockAgentAdapter(),
    store: ctx.store,
    statusPath: ctx.statusPath,
    adapters: [],
    targets: [
      buildMockExecutionTarget({
        id: 'local',
        kind: 'local-pty',
        identity: buildTargetIdentity('local-pty', {}),
        provider: ctx.local,
      }),
    ],
  });

  registerTestCleanup(() => {
    manager.detachAll();
  });

  manager.log = ctx.log;

  manager.restore(
    buildMockFleetEntry({
      sessionID: toSessionID('s-c-parent'),
      name: 'wrangler',
      cwd: '/work/proj',
      agentSessionID: toAgentSessionID('c-parent'),
      agent: 'claude',
    }),
  );

  const child = manager.restore(
    buildMockFleetEntry({
      sessionID: toSessionID('s-c-child'),
      name: 'worker',
      cwd: '/work/proj',
      agentSessionID: toAgentSessionID('c-child'),
      agent: 'claude',
      parent: toSessionID('s-c-parent'),
      hostKey: toSessionID('s-c-parent'),
    }),
  );

  const detached = manager.updateSession(child.id, { parent: null, pinned: true });

  expect(detached).toBe('shared_host');
  expect(child.parent).toBe(toSessionID('s-c-parent'));
  expect(child.pinned).toBeFalse();
});

test('it pins a sub-session in the update that detaches it', async () => {
  const ctx = await setupTest();

  const manager = createSessionManager({
    legacyBrokerPlaceholders: [],
    fallback: buildMockAgentAdapter(),
    store: ctx.store,
    statusPath: ctx.statusPath,
    adapters: [],
    targets: [
      buildMockExecutionTarget({
        id: 'local',
        kind: 'local-pty',
        identity: buildTargetIdentity('local-pty', {}),
        provider: ctx.local,
      }),
    ],
  });

  registerTestCleanup(() => {
    manager.detachAll();
  });

  manager.log = ctx.log;

  manager.restore(
    buildMockFleetEntry({
      sessionID: toSessionID('s-c-parent'),
      name: 'wrangler',
      cwd: '/work/proj',
      agentSessionID: toAgentSessionID('c-parent'),
      agent: 'claude',
    }),
  );

  const child = manager.restore(
    buildMockFleetEntry({
      sessionID: toSessionID('s-c-child'),
      name: 'worker',
      cwd: '/work/proj',
      agentSessionID: toAgentSessionID('c-child'),
      agent: 'claude',
      parent: toSessionID('s-c-parent'),
    }),
  );

  const updated = manager.updateSession(child.id, { parent: null, pinned: true });

  expect(updated).toBeTrue();
  expect(child.pinned).toBeTrue();
});

test('it persists a detached sub-session as top-level', async () => {
  const ctx = await setupTest();

  const manager = createSessionManager({
    legacyBrokerPlaceholders: [],
    fallback: buildMockAgentAdapter(),
    store: ctx.store,
    statusPath: ctx.statusPath,
    adapters: [],
    targets: [
      buildMockExecutionTarget({
        id: 'local',
        kind: 'local-pty',
        identity: buildTargetIdentity('local-pty', {}),
        provider: ctx.local,
      }),
    ],
  });

  registerTestCleanup(() => {
    manager.detachAll();
  });

  manager.log = ctx.log;

  manager.restore(
    buildMockFleetEntry({
      sessionID: toSessionID('s-c-parent'),
      name: 'wrangler',
      cwd: '/work/proj',
      agentSessionID: toAgentSessionID('c-parent'),
      agent: 'claude',
    }),
  );

  const child = manager.restore(
    buildMockFleetEntry({
      sessionID: toSessionID('s-c-child'),
      name: 'worker',
      cwd: '/work/proj',
      agentSessionID: toAgentSessionID('c-child'),
      agent: 'claude',
      parent: toSessionID('s-c-parent'),
    }),
  );

  manager.updateSession(child.id, { parent: null });

  await manager.writeFleet();

  const stored = await ctx.store.loadFleet();

  expect(stored).toStrictEqual([
    {
      sessionID: toSessionID('s-c-parent'),
      name: 'wrangler',
      cwd: '/work/proj',
      agentSessionID: toAgentSessionID('c-parent'),
      agent: 'claude',
      target: 'local',
      targetIdentity: buildTargetIdentity('local-pty', {}),
      lastAttachedAt: expect.toBeNumber(),
    },
    {
      sessionID: toSessionID('s-c-child'),
      name: 'worker',
      cwd: '/work/proj',
      agentSessionID: toAgentSessionID('c-child'),
      agent: 'claude',
      target: 'local',
      targetIdentity: buildTargetIdentity('local-pty', {}),
      lastAttachedAt: expect.toBeNumber(),
    },
  ]);
});

test('it pins a parent that has a sub-session', async () => {
  const ctx = await setupTest();

  const manager = createSessionManager({
    legacyBrokerPlaceholders: [],
    fallback: buildMockAgentAdapter(),
    store: ctx.store,
    statusPath: ctx.statusPath,
    adapters: [],
    targets: [
      buildMockExecutionTarget({
        id: 'local',
        kind: 'local-pty',
        identity: buildTargetIdentity('local-pty', {}),
        provider: ctx.local,
      }),
    ],
  });

  registerTestCleanup(() => {
    manager.detachAll();
  });

  manager.log = ctx.log;

  const parent = manager.restore(
    buildMockFleetEntry({
      sessionID: toSessionID('s-c-parent'),
      name: 'wrangler',
      cwd: '/work/proj',
      agentSessionID: toAgentSessionID('c-parent'),
      agent: 'claude',
    }),
  );

  manager.restore(
    buildMockFleetEntry({
      sessionID: toSessionID('s-c-child'),
      name: 'worker',
      cwd: '/work/proj',
      agentSessionID: toAgentSessionID('c-child'),
      agent: 'claude',
      parent: toSessionID('s-c-parent'),
    }),
  );

  expect(manager.updateSession(parent.id, { pinned: true })).toBeTrue();
});

test("it keeps a finished turn's last message as the session result", async () => {
  const ctx = await setupTest();

  const manager = createSessionManager({
    legacyBrokerPlaceholders: [],
    fallback: buildMockAgentAdapter(),
    store: ctx.store,
    statusPath: ctx.statusPath,
    adapters: [
      buildMockAgentAdapter({
        planHookEvents: () => ({ events: [{ kind: 'done', result: 'all green' }] }),
      }),
    ],
    targets: [
      buildMockExecutionTarget({
        id: 'local',
        kind: 'local-pty',
        identity: buildTargetIdentity('local-pty', {}),
        provider: ctx.local,
      }),
    ],
  });

  registerTestCleanup(() => {
    manager.detachAll();
  });

  manager.log = ctx.log;

  const session = await manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: 'go',
    cols: 80,
    rows: 24,
    resume: toAgentSessionID('c-1'),
  });

  manager.applyHook({ atcId: session.id, event: 'Stop', payload: {} });

  await manager.writeFleet();

  const stored = await ctx.store.loadFleet();

  expect(stored).toStrictEqual([
    {
      sessionID: session.id,
      name: 'worker',
      cwd: ctx.directory,
      agentSessionID: toAgentSessionID('c-1'),
      logAgentSessionID: toAgentSessionID('c-1'),
      agent: 'claude',
      target: 'local',
      targetIdentity: buildTargetIdentity('local-pty', {}),
      lastAttachedAt: expect.toBeNumber(),
      prompt: 'go',
      result: 'all green',
    },
  ]);
});

test('it keeps a name the agent set and reports the rename it skipped', async () => {
  const ctx = await setupTest();

  const manager = createSessionManager({
    legacyBrokerPlaceholders: [],
    fallback: buildMockAgentAdapter(),
    store: ctx.store,
    statusPath: ctx.statusPath,
    adapters: [
      buildMockAgentAdapter({
        planHookEvents: () => ({ events: [{ kind: 'started', nameSource: '/t/c-1.jsonl' }] }),
        loadName: () => Promise.resolve({ name: 'claude-named', namedBy: 'agent' }),
      }),
    ],
    targets: [
      buildMockExecutionTarget({
        id: 'local',
        kind: 'local-pty',
        identity: buildTargetIdentity('local-pty', {}),
        provider: ctx.local,
      }),
    ],
  });

  registerTestCleanup(() => {
    manager.detachAll();
  });

  manager.log = ctx.log;

  const session = await manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: 'go',
    cols: 80,
    rows: 24,
    resume: toAgentSessionID('c-1'),
  });

  manager.applyHook({ atcId: session.id, event: 'SessionStart', payload: {} });

  await waitFor(() => {
    expect(session.namedBy).toBe('agent');
  });

  const updated = manager.updateSession(session.id, { name: 'typed', pinned: true });

  expect(updated).toBe('agent_named');
  expect(session.name).toBe('claude-named');
  expect(session.pinned).toBeTrue();
});

test('it reads no name for a remote session whose target changed since it was bound', async () => {
  const ctx = await setupTest();

  const loadName = mock<AgentAdapter['loadName']>(() => Promise.resolve(null));

  const manager = createSessionManager({
    legacyBrokerPlaceholders: [],
    fallback: buildMockAgentAdapter(),
    store: ctx.store,
    statusPath: ctx.statusPath,
    adapters: [
      buildMockAgentAdapter({
        planHookEvents: () => ({ events: [{ kind: 'started', nameSource: '/t/c-1.jsonl' }] }),
        loadName,
      }),
    ],
    targets: [
      buildMockExecutionTarget({
        id: 'box',
        kind: 'remote',
        identity: 'remote:test',
        provider: buildStubMemoryProvider({
          kind: 'remote',
          remote: true,
          guest: { directory: '/tmp/atc', atc: '/tmp/atc/bin/atc' },
        }),
      }),
    ],
  });

  registerTestCleanup(() => {
    manager.detachAll();
  });

  manager.log = ctx.log;

  const session = await manager.spawn({
    cwd: '/root/work',
    name: 'worker',
    prompt: 'go',
    cols: 80,
    rows: 24,
    target: 'box',
  });

  session.targetIdentity = 'remote:replaced';

  manager.applyHook({ atcId: session.id, event: 'SessionStart', payload: {} });

  expect(loadName).not.toHaveBeenCalled();
});

test('it truncates a stored result past 16 KiB', async () => {
  const ctx = await setupTest();

  const manager = createSessionManager({
    legacyBrokerPlaceholders: [],
    fallback: buildMockAgentAdapter(),
    store: ctx.store,
    statusPath: ctx.statusPath,
    adapters: [
      buildMockAgentAdapter({
        planHookEvents: () => ({ events: [{ kind: 'done', result: 'x'.repeat(20_000) }] }),
      }),
    ],
    targets: [
      buildMockExecutionTarget({
        id: 'local',
        kind: 'local-pty',
        identity: buildTargetIdentity('local-pty', {}),
        provider: ctx.local,
      }),
    ],
  });

  registerTestCleanup(() => {
    manager.detachAll();
  });

  manager.log = ctx.log;

  const session = await manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: 'go',
    cols: 80,
    rows: 24,
    resume: toAgentSessionID('c-1'),
  });

  manager.applyHook({ atcId: session.id, event: 'Stop', payload: {} });

  await manager.writeFleet();

  const [stored] = await ctx.store.loadFleet();

  expect(stored?.result).toBe(`${'x'.repeat(16_381)}…`);
});

test('it persists the transcript path its hooks report', async () => {
  const ctx = await setupTest();

  const manager = createSessionManager({
    legacyBrokerPlaceholders: [],
    fallback: buildMockAgentAdapter(),
    store: ctx.store,
    statusPath: ctx.statusPath,
    adapters: [
      buildMockAgentAdapter({
        planHookEvents: () => ({
          events: [
            {
              kind: 'started',
              agentSessionID: toAgentSessionID('c-2'),
              transcriptSource: '/t/c-2.jsonl',
            },
          ],
        }),
      }),
    ],
    targets: [
      buildMockExecutionTarget({
        id: 'local',
        kind: 'local-pty',
        identity: buildTargetIdentity('local-pty', {}),
        provider: ctx.local,
      }),
    ],
  });

  registerTestCleanup(() => {
    manager.detachAll();
  });

  manager.log = ctx.log;

  const session = await manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
  });

  manager.applyHook({ atcId: session.id, event: 'SessionStart', payload: {} });

  await manager.writeFleet();

  const stored = await ctx.store.loadFleet();

  expect(stored).toStrictEqual([
    {
      sessionID: session.id,
      name: 'worker',
      cwd: ctx.directory,
      agentSessionID: toAgentSessionID('c-2'),
      logAgentSessionID: toAgentSessionID('c-2'),
      agent: 'claude',
      target: 'local',
      targetIdentity: buildTargetIdentity('local-pty', {}),
      lastAttachedAt: expect.toBeNumber(),
      transcriptPath: '/t/c-2.jsonl',
    },
  ]);
});

test('it keeps a crashed sibling restorable as live when another session finishes a turn', async () => {
  const ctx = await setupTest();

  const manager = createSessionManager({
    legacyBrokerPlaceholders: [],
    fallback: buildMockAgentAdapter(),
    store: ctx.store,
    statusPath: ctx.statusPath,
    adapters: [
      buildMockAgentAdapter({
        planHookEvents: () => ({ events: [{ kind: 'done', result: 'all green' }] }),
      }),
    ],
    targets: [
      buildMockExecutionTarget({
        id: 'local',
        kind: 'local-pty',
        identity: buildTargetIdentity('local-pty', {}),
        provider: ctx.local,
      }),
    ],
  });

  registerTestCleanup(() => {
    manager.detachAll();
  });

  manager.log = ctx.log;

  const finisher = await manager.spawn({
    cwd: ctx.directory,
    name: 'finisher',
    prompt: 'go',
    cols: 80,
    rows: 24,
    resume: toAgentSessionID('c-1'),
  });

  const crasher = await manager.spawn({
    cwd: ctx.directory,
    name: 'crasher',
    prompt: 'go',
    cols: 80,
    rows: 24,
    resume: toAgentSessionID('c-2'),
  });

  await manager.writeFleet();

  const [, crashed] = ctx.local.harnesses;

  invariant(crashed);

  crashed.emitExit({ exitCode: 1 });

  await waitFor(() => {
    expect(crasher.state).toBe('exited');
  });

  manager.applyHook({ atcId: finisher.id, event: 'Stop', payload: {} });

  await waitFor(async () => {
    const stored = await ctx.store.loadFleet();

    expect(stored).toStrictEqual([
      {
        sessionID: finisher.id,
        name: 'finisher',
        cwd: ctx.directory,
        agentSessionID: toAgentSessionID('c-1'),
        logAgentSessionID: toAgentSessionID('c-1'),
        agent: 'claude',
        target: 'local',
        targetIdentity: buildTargetIdentity('local-pty', {}),
        lastAttachedAt: expect.toBeNumber(),
        prompt: 'go',
        result: 'all green',
      },
      {
        sessionID: crasher.id,
        name: 'crasher',
        cwd: ctx.directory,
        agentSessionID: toAgentSessionID('c-2'),
        logAgentSessionID: toAgentSessionID('c-2'),
        agent: 'claude',
        target: 'local',
        targetIdentity: buildTargetIdentity('local-pty', {}),
        lastAttachedAt: expect.toBeNumber(),
        prompt: 'go',
      },
    ]);
  });
});

test('it lets go of each harness when disposed', async () => {
  const ctx = await setupTest();

  const manager = createSessionManager({
    legacyBrokerPlaceholders: [],
    fallback: buildMockAgentAdapter(),
    store: ctx.store,
    statusPath: ctx.statusPath,
    adapters: [],
    targets: [
      buildMockExecutionTarget({
        id: 'local',
        kind: 'local-pty',
        identity: buildTargetIdentity('local-pty', {}),
        provider: ctx.local,
      }),
    ],
  });

  registerTestCleanup(() => {
    manager.detachAll();
  });

  manager.log = ctx.log;

  await manager.spawn({ cwd: ctx.directory, name: 'worker', prompt: '', cols: 80, rows: 24 });
  await manager.spawn({ cwd: ctx.directory, name: 'helper', prompt: '', cols: 80, rows: 24 });

  manager[Symbol.dispose]();

  expect(ctx.local.harnesses.map((harness) => harness.isDetached())).toStrictEqual([true, true]);
});

test('it allows a second disposal', async () => {
  const ctx = await setupTest();

  const manager = createSessionManager({
    legacyBrokerPlaceholders: [],
    fallback: buildMockAgentAdapter(),
    store: ctx.store,
    statusPath: ctx.statusPath,
    adapters: [],
    targets: [
      buildMockExecutionTarget({
        id: 'local',
        kind: 'local-pty',
        identity: buildTargetIdentity('local-pty', {}),
        provider: ctx.local,
      }),
    ],
  });

  registerTestCleanup(() => {
    manager.detachAll();
  });

  manager.log = ctx.log;

  await manager.spawn({ cwd: ctx.directory, name: 'worker', prompt: '', cols: 80, rows: 24 });

  manager[Symbol.dispose]();

  expect(() => {
    manager[Symbol.dispose]();
  }).not.toThrow();
});

test('it gives the boot handler it was built with the first spawn on the harness start', async () => {
  const ctx = await setupTest();

  const onBoot = mock<(session: Session, cols: number, rows: number) => void>();

  const manager = createSessionManager({
    legacyBrokerPlaceholders: [],
    fallback: buildMockAgentAdapter(),
    store: ctx.store,
    statusPath: ctx.statusPath,
    adapters: [],
    targets: [
      buildMockExecutionTarget({
        id: 'local',
        kind: 'local-pty',
        identity: buildTargetIdentity('local-pty', {}),
        provider: ctx.local,
      }),
    ],
    targetErrors: [],
    events: { onBoot },
  });

  registerTestCleanup(() => {
    manager.detachAll();
  });

  const session = await manager.spawn({
    cwd: ctx.directory,
    name: 'lighthouse',
    prompt: '',
    cols: 100,
    rows: 30,
  });

  expect(onBoot).toHaveBeenCalledExactlyOnceWith(session, 100, 30);
});

test('it gives the event handler it was built with a session restored at daemon boot', async () => {
  const ctx = await setupTest();

  const onEvent = mock<(kind: SessionEventKind, session: Session) => void>();

  const manager = createSessionManager({
    legacyBrokerPlaceholders: [],
    fallback: buildMockAgentAdapter(),
    store: ctx.store,
    statusPath: ctx.statusPath,
    adapters: [],
    targets: [
      buildMockExecutionTarget({
        id: 'local',
        kind: 'local-pty',
        identity: buildTargetIdentity('local-pty', {}),
        provider: ctx.local,
      }),
    ],
    targetErrors: [],
    events: { onEvent },
  });

  registerTestCleanup(() => {
    manager.detachAll();
  });

  const restored = manager.restore(
    buildMockFleetEntry({
      sessionID: toSessionID('s-harbor'),
      name: 'harbor',
      cwd: '/work/harbor',
      agentSessionID: toAgentSessionID('c-harbor'),
      agent: 'claude',
    }),
  );

  expect(onEvent).toHaveBeenCalledExactlyOnceWith('added', restored);
});

test("it reports a session's harness as running while a failed spawn's kill of it is unconfirmed", async () => {
  const ctx = await setupTest();

  const manager = createSessionManager({
    legacyBrokerPlaceholders: [],
    fallback: buildMockAgentAdapter(),
    store: ctx.store,
    statusPath: ctx.statusPath,
    adapters: [],
    targets: [
      buildMockExecutionTarget({
        id: 'local',
        kind: 'local-pty',
        identity: buildTargetIdentity('local-pty', {}),
        provider: ctx.local,
      }),
    ],
  });

  registerTestCleanup(() => {
    manager.detachAll();
  });

  manager.log = ctx.log;
  manager.failedSpawnExitWaitMs = 1;

  const spawn = manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: 'go',
    cols: 80,
    rows: 24,
    answer: () => {
      ctx.local.harnesses[0]?.holdExit();
      throw new Error('the answer step refused');
    },
  });

  expect(spawn).rejects.toThrow(/taking back its harness step failed/u);

  const [session] = manager.sessions;

  invariant(session !== undefined);

  const ended = await manager.probeHarnessEnded(session.id);

  expect(ended).toBeFalse();
});

test('it reports a harness that exited as an end atc confirmed', async () => {
  const ctx = await setupTest();
  const end = await ctx.startSessionEnd();

  end.harness.emitExit({ exitCode: 0 });

  expect(end.readLifecycle()).toStrictEqual({
    desired: 'run',
    vm: 'none',
    harness: 'exited',
    attachment: 'local',
    endConfirmed: true,
  });
});

test('it reports a harness whose reconnect gave up as an end atc did not confirm', async () => {
  const ctx = await setupTest();
  const end = await ctx.startSessionEnd();

  end.harness.emitExit({ exitCode: 0, reason: 'ended' });

  expect(end.readLifecycle()).toStrictEqual({
    desired: 'run',
    vm: 'none',
    harness: 'exited',
    attachment: 'local',
    endConfirmed: false,
  });
});

test('it reports no end flag once a session whose reconnect gave up has a harness again', async () => {
  const ctx = await setupTest();
  const end = await ctx.startSessionEnd();

  end.harness.emitExit({ exitCode: 0, reason: 'ended' });

  end.session.agentSessionID = toAgentSessionID('c-revived');

  await end.manager.adoptTerminal(end.session.id, 80, 24);

  expect(end.readLifecycle()).toStrictEqual({
    desired: 'run',
    vm: 'none',
    harness: 'running',
    attachment: 'local',
  });
});

test('it reports a stopped session as an unconfirmed end until its harness exits', async () => {
  const ctx = await setupTest();
  const end = await ctx.startSessionEnd();

  end.harness.holdExit();

  await end.manager.kill(end.session.id, true);

  expect(end.readLifecycle()).toStrictEqual({
    desired: 'stop',
    vm: 'none',
    harness: 'exited',
    attachment: 'local',
    endConfirmed: false,
  });

  end.harness.emitExit({ exitCode: 0 });

  await waitFor(() => {
    expect(end.readLifecycle()?.endConfirmed).toBeTrue();
  });

  expect(end.readLifecycle()).toStrictEqual({
    desired: 'stop',
    vm: 'none',
    harness: 'exited',
    attachment: 'local',
    endConfirmed: true,
  });
});

test('it keeps a failed turn as an error on attach, with the error text', async () => {
  const ctx = await setupTest();

  const events: Readonly<Record<string, AdapterEvent>> = {
    StopFailure: {
      kind: 'error',
      message: 'API Error: weekly limit reached',
      detail: 'API Error: weekly limit reached',
    },
  };

  const manager = createSessionManager({
    legacyBrokerPlaceholders: [],
    fallback: buildMockAgentAdapter(),
    store: ctx.store,
    statusPath: ctx.statusPath,
    adapters: [
      buildMockAgentAdapter({
        planHookEvents: (hook) => ({ events: [events[hook.event] ?? { kind: 'heartbeat' }] }),
      }),
    ],
    targets: [
      buildMockExecutionTarget({
        id: 'local',
        kind: 'local-pty',
        identity: buildTargetIdentity('local-pty', {}),
        provider: ctx.local,
      }),
    ],
  });

  registerTestCleanup(() => {
    manager.detachAll();
  });

  const session = await manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: 'go',
    cols: 80,
    rows: 24,
  });

  manager.applyHook({ atcId: session.id, event: 'StopFailure', payload: {} });
  manager.attach(session.id);

  expect({ state: session.state, lastMsg: session.lastMsg }).toStrictEqual({
    state: 'error',
    lastMsg: 'API Error: weekly limit reached',
  });
});

test('it keeps a session blocked on a permission prompt after attach', async () => {
  const ctx = await setupTest();

  const events: Readonly<Record<string, AdapterEvent>> = {
    Notification: { kind: 'blocked', blocked: { kind: 'permission' }, message: 'Allow the edit?' },
  };

  const manager = createSessionManager({
    legacyBrokerPlaceholders: [],
    fallback: buildMockAgentAdapter(),
    store: ctx.store,
    statusPath: ctx.statusPath,
    adapters: [
      buildMockAgentAdapter({
        planHookEvents: (hook) => ({ events: [events[hook.event] ?? { kind: 'heartbeat' }] }),
      }),
    ],
    targets: [
      buildMockExecutionTarget({
        id: 'local',
        kind: 'local-pty',
        identity: buildTargetIdentity('local-pty', {}),
        provider: ctx.local,
      }),
    ],
  });

  registerTestCleanup(() => {
    manager.detachAll();
  });

  const session = await manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: 'go',
    cols: 80,
    rows: 24,
  });

  manager.applyHook({ atcId: session.id, event: 'Notification', payload: {} });
  manager.attach(session.id);

  expect({
    state: session.state,
    kind: session.kind,
    lastMsg: session.lastMsg,
  }).toStrictEqual({
    state: 'blocked',
    kind: 'permission',
    lastMsg: 'Allow the edit?',
  });
});

test('it moves a finished turn to idle on attach', async () => {
  const ctx = await setupTest();

  const events: Readonly<Record<string, AdapterEvent>> = {
    Stop: { kind: 'done' },
  };

  const manager = createSessionManager({
    legacyBrokerPlaceholders: [],
    fallback: buildMockAgentAdapter(),
    store: ctx.store,
    statusPath: ctx.statusPath,
    adapters: [
      buildMockAgentAdapter({
        planHookEvents: (hook) => ({ events: [events[hook.event] ?? { kind: 'heartbeat' }] }),
      }),
    ],
    targets: [
      buildMockExecutionTarget({
        id: 'local',
        kind: 'local-pty',
        identity: buildTargetIdentity('local-pty', {}),
        provider: ctx.local,
      }),
    ],
  });

  registerTestCleanup(() => {
    manager.detachAll();
  });

  const session = await manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: 'go',
    cols: 80,
    rows: 24,
  });

  manager.applyHook({ atcId: session.id, event: 'Stop', payload: {} });
  manager.attach(session.id);

  expect(session.state).toBe('idle');
});

test('it moves a finished turn to idle when the session is acknowledged', async () => {
  const ctx = await setupTest();

  const events: Readonly<Record<string, AdapterEvent>> = {
    Stop: { kind: 'done' },
  };

  const manager = createSessionManager({
    legacyBrokerPlaceholders: [],
    fallback: buildMockAgentAdapter(),
    store: ctx.store,
    statusPath: ctx.statusPath,
    adapters: [
      buildMockAgentAdapter({
        planHookEvents: (hook) => ({ events: [events[hook.event] ?? { kind: 'heartbeat' }] }),
      }),
    ],
    targets: [
      buildMockExecutionTarget({
        id: 'local',
        kind: 'local-pty',
        identity: buildTargetIdentity('local-pty', {}),
        provider: ctx.local,
      }),
    ],
  });

  registerTestCleanup(() => {
    manager.detachAll();
  });

  const session = await manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: 'go',
    cols: 80,
    rows: 24,
  });

  manager.applyHook({ atcId: session.id, event: 'Stop', payload: {} });
  manager.ack(session.id);

  expect(session.state).toBe('idle');
});

test('it leaves a blocked session blocked when it is acknowledged', async () => {
  const ctx = await setupTest();

  const events: Readonly<Record<string, AdapterEvent>> = {
    Notification: { kind: 'blocked', blocked: { kind: 'permission' }, message: 'Allow the edit?' },
  };

  const manager = createSessionManager({
    legacyBrokerPlaceholders: [],
    fallback: buildMockAgentAdapter(),
    store: ctx.store,
    statusPath: ctx.statusPath,
    adapters: [
      buildMockAgentAdapter({
        planHookEvents: (hook) => ({ events: [events[hook.event] ?? { kind: 'heartbeat' }] }),
      }),
    ],
    targets: [
      buildMockExecutionTarget({
        id: 'local',
        kind: 'local-pty',
        identity: buildTargetIdentity('local-pty', {}),
        provider: ctx.local,
      }),
    ],
  });

  registerTestCleanup(() => {
    manager.detachAll();
  });

  const session = await manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: 'go',
    cols: 80,
    rows: 24,
  });

  manager.applyHook({ atcId: session.id, event: 'Notification', payload: {} });
  manager.ack(session.id);

  expect(session.state).toBe('blocked');
});

test('it leaves a finished turn done while the owner is not looking', async () => {
  const ctx = await setupTest();

  const events: Readonly<Record<string, AdapterEvent>> = {
    Stop: { kind: 'done' },
  };

  const manager = createSessionManager({
    legacyBrokerPlaceholders: [],
    fallback: buildMockAgentAdapter(),
    store: ctx.store,
    statusPath: ctx.statusPath,
    adapters: [
      buildMockAgentAdapter({
        planHookEvents: (hook) => ({ events: [events[hook.event] ?? { kind: 'heartbeat' }] }),
      }),
    ],
    targets: [
      buildMockExecutionTarget({
        id: 'local',
        kind: 'local-pty',
        identity: buildTargetIdentity('local-pty', {}),
        provider: ctx.local,
      }),
    ],
  });

  registerTestCleanup(() => {
    manager.detachAll();
  });

  const session = await manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: 'go',
    cols: 80,
    rows: 24,
  });

  manager.applyHook({ atcId: session.id, event: 'Stop', payload: {} });

  expect(session.state).toBe('done');
});

test('it leaves a turn that ends under the focused session idle', async () => {
  const ctx = await setupTest();

  const events: Readonly<Record<string, AdapterEvent>> = {
    Stop: { kind: 'done' },
  };

  const manager = createSessionManager({
    legacyBrokerPlaceholders: [],
    fallback: buildMockAgentAdapter(),
    store: ctx.store,
    statusPath: ctx.statusPath,
    adapters: [
      buildMockAgentAdapter({
        planHookEvents: (hook) => ({ events: [events[hook.event] ?? { kind: 'heartbeat' }] }),
      }),
    ],
    targets: [
      buildMockExecutionTarget({
        id: 'local',
        kind: 'local-pty',
        identity: buildTargetIdentity('local-pty', {}),
        provider: ctx.local,
      }),
    ],
  });

  registerTestCleanup(() => {
    manager.detachAll();
  });

  const session = await manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: 'go',
    cols: 80,
    rows: 24,
  });

  manager.watchedIDs.add(session.id);
  manager.applyHook({ atcId: session.id, event: 'Stop', payload: {} });

  expect(session.state).toBe('idle');
});

test.each([
  { hook: 'UserPromptSubmit', event: { kind: 'working' }, state: 'working' },
  { hook: 'Stop', event: { kind: 'done' }, state: 'done' },
  {
    hook: 'Permission',
    event: { kind: 'blocked', blocked: { kind: 'permission' } },
    state: 'blocked',
  },
  { hook: 'StopFailure', event: { kind: 'error', message: 'Rate limited' }, state: 'error' },
] as const)('it sets a headless session to $state on its $hook hook', async (row) => {
  const ctx = await setupTest();

  const manager = createSessionManager({
    legacyBrokerPlaceholders: [],
    fallback: buildMockAgentAdapter(),
    store: ctx.store,
    statusPath: ctx.statusPath,
    adapters: [buildMockAgentAdapter({ planHookEvents: () => ({ events: [row.event] }) })],
    targets: [
      buildMockExecutionTarget({
        id: 'local',
        kind: 'local-pty',
        identity: buildTargetIdentity('local-pty', {}),
        provider: ctx.local,
      }),
    ],
  });

  registerTestCleanup(() => {
    manager.detachAll();
  });

  const session = await manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: 'go',
    cols: 80,
    rows: 24,
  });

  session.pty = null;
  session.mode = 'headless';

  manager.applyHook({ atcId: session.id, event: row.hook, payload: {} });

  expect(session.state).toBe(row.state);
});

test.each([
  { title: 'a blocked session', before: 'blocked', after: 'idle' },
  { title: 'a working session', before: 'working', after: 'working' },
  { title: 'a failed session', before: 'error', after: 'error' },
] as const)('it applies an idle notice to $title as $after', async (row) => {
  const ctx = await setupTest();

  const manager = createSessionManager({
    legacyBrokerPlaceholders: [],
    fallback: buildMockAgentAdapter(),
    store: ctx.store,
    statusPath: ctx.statusPath,
    adapters: [
      buildMockAgentAdapter({
        planHookEvents: () => ({ events: [{ kind: 'heartbeat', idle: true }] }),
      }),
    ],
    targets: [
      buildMockExecutionTarget({
        id: 'local',
        kind: 'local-pty',
        identity: buildTargetIdentity('local-pty', {}),
        provider: ctx.local,
      }),
    ],
  });

  registerTestCleanup(() => {
    manager.detachAll();
  });

  const session = await manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: 'go',
    cols: 80,
    rows: 24,
  });

  const readState = (): string => session.state;

  session.state = row.before;

  manager.applyHook({ atcId: session.id, event: 'Notification', payload: {} });

  expect(readState()).toBe(row.after);
});

test('it keeps the error text of a failed turn through a later notice that sets no state', async () => {
  const ctx = await setupTest();

  const events: Readonly<Record<string, AdapterEvent>> = {
    StopFailure: {
      kind: 'error',
      message: 'API Error: weekly limit reached',
      detail: 'API Error: weekly limit reached',
    },
    Notification: { kind: 'heartbeat' },
  };

  const manager = createSessionManager({
    legacyBrokerPlaceholders: [],
    fallback: buildMockAgentAdapter(),
    store: ctx.store,
    statusPath: ctx.statusPath,
    adapters: [
      buildMockAgentAdapter({
        planHookEvents: (hook) => ({ events: [events[hook.event] ?? { kind: 'heartbeat' }] }),
      }),
    ],
    targets: [
      buildMockExecutionTarget({
        id: 'local',
        kind: 'local-pty',
        identity: buildTargetIdentity('local-pty', {}),
        provider: ctx.local,
      }),
    ],
  });

  registerTestCleanup(() => {
    manager.detachAll();
  });

  const session = await manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: 'go',
    cols: 80,
    rows: 24,
  });

  manager.applyHook({ atcId: session.id, event: 'StopFailure', payload: {} });
  manager.applyHook({ atcId: session.id, event: 'Notification', payload: {} });

  expect({
    state: session.state,
    lastMsg: session.lastMsg,
    lastDetail: session.lastDetail,
  }).toStrictEqual({
    state: 'error',
    lastMsg: 'API Error: weekly limit reached',
    lastDetail: 'API Error: weekly limit reached',
  });
});

test('it shows a permission notification that follows a failed turn', async () => {
  const ctx = await setupTest();

  const events: Readonly<Record<string, AdapterEvent>> = {
    StopFailure: {
      kind: 'error',
      message: 'API Error: weekly limit reached',
      detail: 'API Error: weekly limit reached',
    },
    Notification: { kind: 'blocked', blocked: { kind: 'permission' }, message: 'Allow the edit?' },
  };

  const manager = createSessionManager({
    legacyBrokerPlaceholders: [],
    fallback: buildMockAgentAdapter(),
    store: ctx.store,
    statusPath: ctx.statusPath,
    adapters: [
      buildMockAgentAdapter({
        planHookEvents: (hook) => ({ events: [events[hook.event] ?? { kind: 'heartbeat' }] }),
      }),
    ],
    targets: [
      buildMockExecutionTarget({
        id: 'local',
        kind: 'local-pty',
        identity: buildTargetIdentity('local-pty', {}),
        provider: ctx.local,
      }),
    ],
  });

  registerTestCleanup(() => {
    manager.detachAll();
  });

  const session = await manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: 'go',
    cols: 80,
    rows: 24,
  });

  manager.applyHook({ atcId: session.id, event: 'StopFailure', payload: {} });
  manager.applyHook({ atcId: session.id, event: 'Notification', payload: {} });

  expect({ state: session.state, lastMsg: session.lastMsg }).toStrictEqual({
    state: 'blocked',
    lastMsg: 'Allow the edit?',
  });
});

test('it moves a failed session to working when the next prompt is submitted', async () => {
  const ctx = await setupTest();

  const events: Readonly<Record<string, AdapterEvent>> = {
    StopFailure: {
      kind: 'error',
      message: 'API Error: weekly limit reached',
      detail: 'API Error: weekly limit reached',
    },
    UserPromptSubmit: { kind: 'working', message: 'try again' },
  };

  const manager = createSessionManager({
    legacyBrokerPlaceholders: [],
    fallback: buildMockAgentAdapter(),
    store: ctx.store,
    statusPath: ctx.statusPath,
    adapters: [
      buildMockAgentAdapter({
        planHookEvents: (hook) => ({ events: [events[hook.event] ?? { kind: 'heartbeat' }] }),
      }),
    ],
    targets: [
      buildMockExecutionTarget({
        id: 'local',
        kind: 'local-pty',
        identity: buildTargetIdentity('local-pty', {}),
        provider: ctx.local,
      }),
    ],
  });

  registerTestCleanup(() => {
    manager.detachAll();
  });

  const session = await manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: 'go',
    cols: 80,
    rows: 24,
  });

  manager.applyHook({ atcId: session.id, event: 'StopFailure', payload: {} });
  manager.applyHook({ atcId: session.id, event: 'UserPromptSubmit', payload: {} });

  expect({ state: session.state, lastMsg: session.lastMsg }).toStrictEqual({
    state: 'working',
    lastMsg: 'try again',
  });
});
