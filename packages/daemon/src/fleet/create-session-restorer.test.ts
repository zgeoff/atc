import { expect, mock, test } from 'bun:test';
import type { AgentAdapter } from '@atc/plugin-api';
import { buildMockAgentAdapter } from '@atc/plugin-api/test-utils/build-mock-agent-adapter';
import { buildTargetIdentity } from '@atc/store';
import { buildMockFleetEntry } from '@atc/store/test-utils/build-mock-fleet-entry';
import { toAgentSessionID, toSessionID } from '@atcx/contract';
import { systemClock } from '@zgeoff/std';
import { createSessionRegistry } from '../sessions/create-session-registry';
import { buildMockExecutionTarget } from '../test-utils/build-mock-execution-target';
import { buildMockSession } from '../test-utils/build-mock-session';
import { buildStubMemoryProvider } from '../test-utils/build-stub-memory-provider';
import type { ExecutionTarget } from './build-execution-targets';
import { createSessionRestorer } from './create-session-restorer';

interface SetupConfig {
  readonly adapters: readonly AgentAdapter[];
  readonly targets: readonly ExecutionTarget[];
}

function setupTest(config: SetupConfig) {
  const callbacks = { onEvent: mock<() => void>(), getClock: () => systemClock };

  const fleet = {
    emitChange: mock<() => void>(),
    writeStatus: mock<() => void>(),
    tryUpdateFleetEntry: mock(() => Promise.resolve(true)),
  };

  const registry = createSessionRegistry({
    fallback: null,
    adapters: config.adapters,
    targets: config.targets,
    targetErrors: [],
    callbacks,
  });

  const restorer = createSessionRestorer({ registry, fleet, callbacks });

  return { registry, restorer, fleet, callbacks };
}

test('it restores an entry whose agent id is registered as waiting for its terminal', () => {
  const ctx = setupTest({
    adapters: [buildMockAgentAdapter()],
    targets: [
      buildMockExecutionTarget({
        id: 'local',
        kind: 'local-pty',
        identity: buildTargetIdentity('local-pty', {}),
        provider: buildStubMemoryProvider(),
      }),
    ],
  });

  const session = ctx.restorer.restore(
    buildMockFleetEntry({
      sessionID: toSessionID('s-c-1'),
      name: 'claude work',
      cwd: '/work/proj',
      agentSessionID: toAgentSessionID('c-1'),
      agent: 'claude',
    }),
  );

  expect(session.lastMsg).toBe('waiting to restore');
});

test('it restores an entry whose agent id is unregistered with a message that the adapter is missing', () => {
  const ctx = setupTest({
    adapters: [buildMockAgentAdapter()],
    targets: [
      buildMockExecutionTarget({
        id: 'local',
        kind: 'local-pty',
        identity: buildTargetIdentity('local-pty', {}),
        provider: buildStubMemoryProvider(),
      }),
    ],
  });

  const session = ctx.restorer.restore(
    buildMockFleetEntry({
      sessionID: toSessionID('s-z-1'),
      name: 'glm work',
      cwd: '/work/proj',
      agentSessionID: toAgentSessionID('z-1'),
      agent: 'zai',
    }),
  );

  expect(session.lastMsg).toBe("no adapter for 'zai'");
});

test('it links a restored sub-session to the parent already registered under its session id', () => {
  const ctx = setupTest({
    adapters: [buildMockAgentAdapter()],
    targets: [
      buildMockExecutionTarget({
        id: 'local',
        kind: 'local-pty',
        identity: buildTargetIdentity('local-pty', {}),
        provider: buildStubMemoryProvider(),
      }),
    ],
  });

  const parent = ctx.restorer.restore(
    buildMockFleetEntry({
      sessionID: toSessionID('s-c-parent'),
      name: 'wrangler',
      cwd: '/work/proj',
      agentSessionID: toAgentSessionID('c-parent'),
      agent: 'claude',
    }),
  );

  const child = ctx.restorer.restore(
    buildMockFleetEntry({
      sessionID: toSessionID('s-c-child'),
      name: 'worker',
      cwd: '/work/proj',
      agentSessionID: toAgentSessionID('c-child'),
      agent: 'claude',
      parent: toSessionID('s-c-parent'),
    }),
  );

  expect(child.parent).toBe(parent.id);
});

test('it restores a sub-session whose parent is absent as a top-level session', () => {
  const ctx = setupTest({
    adapters: [buildMockAgentAdapter()],
    targets: [
      buildMockExecutionTarget({
        id: 'local',
        kind: 'local-pty',
        identity: buildTargetIdentity('local-pty', {}),
        provider: buildStubMemoryProvider(),
      }),
    ],
  });

  const child = ctx.restorer.restore(
    buildMockFleetEntry({
      sessionID: toSessionID('s-c-child'),
      name: 'worker',
      cwd: '/work/proj',
      agentSessionID: toAgentSessionID('c-child'),
      agent: 'claude',
      parent: toSessionID('s-c-gone'),
    }),
  );

  expect(child.parent).toBeNull();
});

test("it restores an entry's prompt, result, and transcript path onto the session", () => {
  const ctx = setupTest({
    adapters: [buildMockAgentAdapter()],
    targets: [
      buildMockExecutionTarget({
        id: 'local',
        kind: 'local-pty',
        identity: buildTargetIdentity('local-pty', {}),
        provider: buildStubMemoryProvider(),
      }),
    ],
  });

  const session = ctx.restorer.restore(
    buildMockFleetEntry({
      sessionID: toSessionID('s-c-1'),
      name: 'wrangler',
      cwd: '/work/proj',
      agentSessionID: toAgentSessionID('c-1'),
      agent: 'claude',
      prompt: 'go',
      result: 'done',
      transcriptPath: '/t.jsonl',
    }),
  );

  expect(session).toMatchObject({ prompt: 'go', result: 'done', transcriptPath: '/t.jsonl' });
  expect(session.transcriptSource).toBeUndefined();
});

test("it restores an entry's agent home onto the session", () => {
  const ctx = setupTest({
    adapters: [buildMockAgentAdapter()],
    targets: [
      buildMockExecutionTarget({
        id: 'local',
        kind: 'local-pty',
        identity: buildTargetIdentity('local-pty', {}),
        provider: buildStubMemoryProvider(),
      }),
    ],
  });

  const session = ctx.restorer.restore(
    buildMockFleetEntry({
      sessionID: toSessionID('s-c-1'),
      agent: 'claude',
      agentHome: '/tmp/atc/sessions/s-c-1/codex-home',
    }),
  );

  expect(session.agentHome).toBe('/tmp/atc/sessions/s-c-1/codex-home');
});

test("it restores an entry's log agent session apart from the agent session the hooks reported", () => {
  const ctx = setupTest({
    adapters: [buildMockAgentAdapter()],
    targets: [
      buildMockExecutionTarget({
        id: 'local',
        kind: 'local-pty',
        identity: buildTargetIdentity('local-pty', {}),
        provider: buildStubMemoryProvider(),
      }),
    ],
  });

  const logged = ctx.restorer.restore(
    buildMockFleetEntry({
      sessionID: toSessionID('s-c-1'),
      agent: 'claude',
      agentSessionID: toAgentSessionID('a-reported'),
      logAgentSessionID: toAgentSessionID('a-launched'),
    }),
  );

  const unlogged = ctx.restorer.restore(
    buildMockFleetEntry({
      sessionID: toSessionID('s-c-2'),
      agent: 'claude',
      agentSessionID: toAgentSessionID('a-reported'),
    }),
  );

  expect(logged.logAgentSessionID).toBe(toAgentSessionID('a-launched'));
  expect(unlogged.logAgentSessionID).toBeUndefined();
});

test("it restores an entry's trusted clone root onto the session", () => {
  const ctx = setupTest({
    adapters: [buildMockAgentAdapter()],
    targets: [
      buildMockExecutionTarget({
        id: 'local',
        kind: 'local-pty',
        identity: buildTargetIdentity('local-pty', {}),
        provider: buildStubMemoryProvider(),
      }),
    ],
  });

  const session = ctx.restorer.restore(
    buildMockFleetEntry({
      sessionID: toSessionID('s-c-1'),
      agent: 'claude',
      trustedRoot: '/home/agent/workspaces/kiln',
    }),
  );

  expect(session.trustedRoot).toBe('/home/agent/workspaces/kiln');
});

test('it restores an entry under the session id its row holds', () => {
  const ctx = setupTest({
    adapters: [buildMockAgentAdapter()],
    targets: [
      buildMockExecutionTarget({
        id: 'local',
        kind: 'local-pty',
        identity: buildTargetIdentity('local-pty', {}),
        provider: buildStubMemoryProvider(),
      }),
    ],
  });

  const session = ctx.restorer.restore(
    buildMockFleetEntry({
      sessionID: toSessionID('7d3f0c1e-2b4a-4c5d-8e9f-0a1b2c3d4e5f'),
      name: 'claude work',
      cwd: '/work/proj',
      agentSessionID: toAgentSessionID('c-1'),
      agent: 'claude',
    }),
  );

  expect(session.id).toBe(toSessionID('7d3f0c1e-2b4a-4c5d-8e9f-0a1b2c3d4e5f'));
});

test('it restores an entry with no agent session id as exited', () => {
  const ctx = setupTest({
    adapters: [buildMockAgentAdapter()],
    targets: [
      buildMockExecutionTarget({
        id: 'local',
        kind: 'local-pty',
        identity: buildTargetIdentity('local-pty', {}),
        provider: buildStubMemoryProvider(),
      }),
    ],
  });

  const session = ctx.restorer.restore({
    sessionID: toSessionID('s-booting'),
    name: 'booting',
    cwd: '/work/proj',
    agent: 'claude',
  });

  expect(session.state).toBe('exited');
  expect(session.lastMsg).toBe('nothing to resume: claude never reported its session id');
});

test('it names the transcript of an entry with no agent session id', () => {
  const ctx = setupTest({
    adapters: [buildMockAgentAdapter()],
    targets: [
      buildMockExecutionTarget({
        id: 'local',
        kind: 'local-pty',
        identity: buildTargetIdentity('local-pty', {}),
        provider: buildStubMemoryProvider(),
      }),
    ],
  });

  const session = ctx.restorer.restore({
    sessionID: toSessionID('s-booting'),
    name: 'booting',
    cwd: '/work/proj',
    agent: 'claude',
    transcriptPath: '/work/logs/booting.jsonl',
  });

  expect(session.lastMsg).toBe(
    'nothing to resume: claude never reported its session id; its transcript is /work/logs/booting.jsonl',
  );
});

test('it queues an entry whose hooks never reported for a restore under the id its agent launched with', () => {
  const ctx = setupTest({
    adapters: [buildMockAgentAdapter()],
    targets: [
      buildMockExecutionTarget({
        id: 'local',
        kind: 'local-pty',
        identity: buildTargetIdentity('local-pty', {}),
        provider: buildStubMemoryProvider(),
      }),
    ],
  });

  const session = ctx.restorer.restore({
    sessionID: toSessionID('s-silent'),
    name: 'silent',
    cwd: '/work/proj',
    agent: 'claude',
    logAgentSessionID: toAgentSessionID('c-launched'),
  });

  expect(session.agentSessionID).toBe(toAgentSessionID('c-launched'));
  expect(ctx.restorer.isUnrestored(session.id)).toBeTrue();
});

test('it marks an entry stored as exited by an older daemon as ended, though its row holds no wish to stop', () => {
  const ctx = setupTest({
    adapters: [buildMockAgentAdapter()],
    targets: [
      buildMockExecutionTarget({
        id: 'local',
        kind: 'local-pty',
        identity: buildTargetIdentity('local-pty', {}),
        provider: buildStubMemoryProvider(),
      }),
    ],
  });

  const session = ctx.restorer.restore(
    buildMockFleetEntry({ sessionID: toSessionID('s-old'), exited: true }),
  );

  expect(session.ended).toBeTrue();
  expect(ctx.restorer.isUnrestored(session.id)).toBeFalse();
});

test.each([
  { title: 'a person set', stored: { namedBy: 'user' as const }, namedBy: 'user' },
  { title: 'with no stored source', stored: {}, namedBy: 'auto' },
])('it restores a name $title as set by $namedBy', (row) => {
  const ctx = setupTest({
    adapters: [buildMockAgentAdapter()],
    targets: [
      buildMockExecutionTarget({
        id: 'local',
        kind: 'local-pty',
        identity: buildTargetIdentity('local-pty', {}),
        provider: buildStubMemoryProvider(),
      }),
    ],
  });

  const session = ctx.restorer.restore(buildMockFleetEntry(row.stored));

  expect(session.namedBy).toBe(row.namedBy);
});

test('it restores an entry on a target this daemon lacks as exited with the target refusal', () => {
  const ctx = setupTest({
    adapters: [buildMockAgentAdapter()],
    targets: [
      buildMockExecutionTarget({
        id: 'local',
        kind: 'local-pty',
        identity: buildTargetIdentity('local-pty', {}),
        provider: buildStubMemoryProvider(),
      }),
    ],
  });

  const session = ctx.restorer.restore(
    buildMockFleetEntry({
      sessionID: toSessionID('s-gone'),
      name: 'stranded',
      cwd: '/work/proj',
      agentSessionID: toAgentSessionID('c-gone'),
      agent: 'claude',
      target: 'box',
      targetIdentity: 'remote-vm:test',
    }),
  );

  expect(session.state).toBe('exited');
  expect(session.lastMsg).toBe("no target 'box'");
});

test('it lists an exited entry left asleep as asleep on a target whose host can sleep', () => {
  const ctx = setupTest({
    adapters: [buildMockAgentAdapter()],
    targets: [
      buildMockExecutionTarget({
        id: 'box',
        kind: 'remote-vm',
        identity: 'remote-vm:test',
        provider: buildStubMemoryProvider({ capabilities: { suspend: true }, remote: true }),
      }),
    ],
  });

  const session = ctx.restorer.restore(
    buildMockFleetEntry({
      sessionID: toSessionID('s-sleeper'),
      name: 'sleeper',
      cwd: '/work/proj',
      agentSessionID: toAgentSessionID('c-sleeper'),
      agent: 'claude',
      exited: true,
      desired: 'sleep',
      target: 'box',
      targetIdentity: 'remote-vm:test',
    }),
  );

  expect(session).toMatchObject({
    state: 'exited',
    lastMsg: 'asleep',
    vm: 'asleep',
    suspended: true,
    attachment: 'detached',
  });
});

test('it lists an exited entry whose host went to sleep on its own as asleep while the operator still wants it running', () => {
  const ctx = setupTest({
    adapters: [buildMockAgentAdapter()],
    targets: [
      buildMockExecutionTarget({
        id: 'box',
        kind: 'remote-vm',
        identity: 'remote-vm:test',
        provider: buildStubMemoryProvider({ capabilities: { suspend: true }, remote: true }),
      }),
    ],
  });

  const session = ctx.restorer.restore(
    buildMockFleetEntry({
      sessionID: toSessionID('s-dozer'),
      name: 'dozer',
      cwd: '/work/proj',
      agentSessionID: toAgentSessionID('c-dozer'),
      agent: 'claude',
      exited: true,
      suspended: true,
      target: 'box',
      targetIdentity: 'remote-vm:test',
    }),
  );

  expect(session).toMatchObject({
    state: 'exited',
    lastMsg: 'asleep',
    desired: 'run',
    vm: 'asleep',
    suspended: true,
    attachment: 'detached',
  });
});

test('it marks a restored live session as still waiting for its terminal', () => {
  const ctx = setupTest({
    adapters: [buildMockAgentAdapter()],
    targets: [
      buildMockExecutionTarget({
        id: 'local',
        kind: 'local-pty',
        identity: buildTargetIdentity('local-pty', {}),
        provider: buildStubMemoryProvider(),
      }),
    ],
  });

  ctx.restorer.restore(
    buildMockFleetEntry({
      sessionID: toSessionID('s-c-1'),
      name: 'claude work',
      cwd: '/work/proj',
      agentSessionID: toAgentSessionID('c-1'),
      agent: 'claude',
    }),
  );

  expect(ctx.restorer.isUnrestored(toSessionID('s-c-1'))).toBeTrue();
});

test('it leaves a restored exited session unmarked', () => {
  const ctx = setupTest({
    adapters: [buildMockAgentAdapter()],
    targets: [
      buildMockExecutionTarget({
        id: 'local',
        kind: 'local-pty',
        identity: buildTargetIdentity('local-pty', {}),
        provider: buildStubMemoryProvider(),
      }),
    ],
  });

  ctx.restorer.restore(
    buildMockFleetEntry({
      sessionID: toSessionID('s-c-1'),
      name: 'claude work',
      cwd: '/work/proj',
      agentSessionID: toAgentSessionID('c-1'),
      agent: 'claude',
      exited: true,
    }),
  );

  expect(ctx.restorer.isUnrestored(toSessionID('s-c-1'))).toBeFalse();
});

test('it counts a restored session as live once its mark is removed', () => {
  const ctx = setupTest({
    adapters: [buildMockAgentAdapter()],
    targets: [
      buildMockExecutionTarget({
        id: 'local',
        kind: 'local-pty',
        identity: buildTargetIdentity('local-pty', {}),
        provider: buildStubMemoryProvider(),
      }),
    ],
  });

  ctx.restorer.restore(
    buildMockFleetEntry({
      sessionID: toSessionID('s-c-1'),
      name: 'claude work',
      cwd: '/work/proj',
      agentSessionID: toAgentSessionID('c-1'),
      agent: 'claude',
    }),
  );

  ctx.restorer.removeUnrestoredMark(toSessionID('s-c-1'));

  expect(ctx.restorer.isUnrestored(toSessionID('s-c-1'))).toBeFalse();
});

test('it leaves a session alone when its checked identity is unchanged', () => {
  const ctx = setupTest({ adapters: [buildMockAgentAdapter()], targets: [] });

  const session = buildMockSession({
    target: 'box',
    targetIdentity: 'remote-vm:0123456789abcdef',
    lastMsg: "target 'box' unavailable",
  });

  ctx.restorer.updateRestoredIdentity(session, 'remote-vm:0123456789abcdef');

  expect(session.lastMsg).toBe("target 'box' unavailable");
  expect(ctx.callbacks.onEvent).not.toHaveBeenCalled();
});

test('it binds a session to a changed identity and resets its message to the restore wait', () => {
  const ctx = setupTest({ adapters: [buildMockAgentAdapter()], targets: [] });

  const session = buildMockSession({
    target: 'box',
    targetIdentity: 'remote-vm:0123456789abcdef',
    lastMsg: "target 'box' binding unverified",
  });

  ctx.restorer.updateRestoredIdentity(session, 'remote-vm:versioned');

  expect(session.targetIdentity).toBe('remote-vm:versioned');
  expect(session.lastMsg).toBe('waiting to restore');
  expect(ctx.callbacks.onEvent).toHaveBeenCalledExactlyOnceWith('state', session);
});

test('it lists an entry that crashed right after a restore as crashed, with no terminal queued', () => {
  const ctx = setupTest({
    adapters: [buildMockAgentAdapter()],
    targets: [
      buildMockExecutionTarget({
        id: 'local',
        kind: 'local-pty',
        identity: buildTargetIdentity('local-pty', {}),
        provider: buildStubMemoryProvider(),
      }),
    ],
  });

  const session = ctx.restorer.restore(
    buildMockFleetEntry({ sessionID: toSessionID('s-loop'), exited: true, crashed: true }),
  );

  expect(session).toMatchObject({ state: 'exited', lastMsg: 'crashed right after a restore' });
  expect(session.crashed).toBeTrue();
  expect(ctx.restorer.isUnrestored(session.id)).toBeFalse();
});
