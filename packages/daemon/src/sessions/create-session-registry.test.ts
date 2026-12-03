import { expect, mock, test } from 'bun:test';
import { buildMockAgentAdapter } from '@atc/plugin-api/test-utils/build-mock-agent-adapter';
import { buildTargetIdentity } from '@atc/store';
import { toSessionID } from '@atcx/contract';
import { buildMockExecutionTarget } from '../test-utils/build-mock-execution-target';
import { buildMockSession } from '../test-utils/build-mock-session';
import { buildStubMemoryProvider } from '../test-utils/build-stub-memory-provider';
import { createSessionRegistry } from './create-session-registry';

test('it resolves an agent id to the registered adapter that declares it', () => {
  const gateway = buildMockAgentAdapter({ id: 'zai' });

  const registry = createSessionRegistry({
    fallback: buildMockAgentAdapter(),
    adapters: [gateway],
    targets: [],
    targetErrors: [],
    callbacks: { onEvent: mock<() => void>() },
  });

  expect(registry.findAdapter('zai')).toBe(gateway);
});

test('it resolves the fallback adapter by its own id, not by another registered one', () => {
  const fallback = buildMockAgentAdapter();

  const registry = createSessionRegistry({
    fallback,
    adapters: [buildMockAgentAdapter({ id: 'zai' })],
    targets: [],
    targetErrors: [],
    callbacks: { onEvent: mock<() => void>() },
  });

  expect(registry.findAdapter('claude')).toBe(fallback);
});

test('it resolves an agent id no adapter declares to no adapter', () => {
  const registry = createSessionRegistry({
    fallback: buildMockAgentAdapter(),
    adapters: [buildMockAgentAdapter({ id: 'zai' })],
    targets: [],
    targetErrors: [],
    callbacks: { onEvent: mock<() => void>() },
  });

  expect(registry.findAdapter('grok')).toBeNull();
});

test('it reports no screen detector when no registered adapter provides one', () => {
  const registry = createSessionRegistry({
    fallback: buildMockAgentAdapter(),
    adapters: [buildMockAgentAdapter({ id: 'zai' })],
    targets: [],
    targetErrors: [],
    callbacks: { onEvent: mock<() => void>() },
  });

  expect(registry.hasScreenDetector).toBeFalse();
});

test('it reports a screen detector when a registered adapter provides one', () => {
  const registry = createSessionRegistry({
    fallback: buildMockAgentAdapter(),
    adapters: [
      buildMockAgentAdapter({
        id: 'zai',
        screenDetector: { detectAttention: () => null, untilAgentStart: false },
      }),
    ],
    targets: [],
    targetErrors: [],
    callbacks: { onEvent: mock<() => void>() },
  });

  expect(registry.hasScreenDetector).toBeTrue();
});

test('it refuses execution on a target the registry does not hold', () => {
  const registry = createSessionRegistry({
    fallback: buildMockAgentAdapter(),
    adapters: [],
    targets: [],
    targetErrors: [],
    callbacks: { onEvent: mock<() => void>() },
  });

  expect(() =>
    registry.requireExecution({ target: 'gone', targetIdentity: null }, 'spawn'),
  ).toThrow(expect.objectContaining({ code: 'unknown_target' }));
});

test('it returns the provider and identity of a usable target', () => {
  const provider = buildStubMemoryProvider({ kind: 'local-pty' });

  const registry = createSessionRegistry({
    fallback: buildMockAgentAdapter(),
    adapters: [],
    targets: [
      buildMockExecutionTarget({
        id: 'local',
        kind: 'local-pty',
        identity: buildTargetIdentity('local-pty', {}),
        provider,
      }),
    ],
    targetErrors: [],
    callbacks: { onEvent: mock<() => void>() },
  });

  expect(
    registry.requireExecution({ target: 'local', targetIdentity: null }, 'spawn'),
  ).toStrictEqual({ provider, identity: buildTargetIdentity('local-pty', {}) });
});

test('it drops a removed session from the list', () => {
  const kept = buildMockSession();
  const dropped = buildMockSession();

  const registry = createSessionRegistry({
    fallback: buildMockAgentAdapter(),
    adapters: [],
    targets: [],
    targetErrors: [],
    callbacks: { onEvent: mock<() => void>() },
  });

  registry.sessions.push(kept, dropped);
  registry.remove(dropped);

  expect(registry.sessions).toStrictEqual([kept]);
});

test('it marks a removed session for deletion at the next fleet write', () => {
  const session = buildMockSession({ id: toSessionID('s-1') });

  const registry = createSessionRegistry({
    fallback: buildMockAgentAdapter(),
    adapters: [],
    targets: [],
    targetErrors: [],
    callbacks: { onEvent: mock<() => void>() },
  });

  registry.sessions.push(session);
  registry.remove(session);

  expect([...registry.removedIDs]).toStrictEqual([toSessionID('s-1')]);
});

test('it clears the focus when the removed session held it', () => {
  const session = buildMockSession();

  const registry = createSessionRegistry({
    fallback: buildMockAgentAdapter(),
    adapters: [],
    targets: [],
    targetErrors: [],
    callbacks: { onEvent: mock<() => void>() },
  });

  registry.sessions.push(session);
  registry.watchedIDs.add(session.id);
  registry.remove(session);

  expect(registry.watchedIDs.has(session.id)).toBe(false);
});

test('it keeps the focus when another session is removed', () => {
  const focused = buildMockSession();
  const dropped = buildMockSession();

  const registry = createSessionRegistry({
    fallback: buildMockAgentAdapter(),
    adapters: [],
    targets: [],
    targetErrors: [],
    callbacks: { onEvent: mock<() => void>() },
  });

  registry.sessions.push(focused, dropped);
  registry.watchedIDs.add(focused.id);
  registry.remove(dropped);

  expect(registry.watchedIDs.has(focused.id)).toBe(true);
});

test('it raises a removed event for a removed session', () => {
  const session = buildMockSession();
  const onEvent = mock<() => void>();

  const registry = createSessionRegistry({
    fallback: buildMockAgentAdapter(),
    adapters: [],
    targets: [],
    targetErrors: [],
    callbacks: { onEvent },
  });

  registry.sessions.push(session);
  registry.remove(session);

  expect(onEvent).toHaveBeenCalledExactlyOnceWith('removed', session);
});

test('it counts the caller itself as in its own tree', () => {
  const caller = buildMockSession();

  const registry = createSessionRegistry({
    fallback: buildMockAgentAdapter(),
    adapters: [],
    targets: [],
    targetErrors: [],
    callbacks: { onEvent: mock<() => void>() },
  });

  registry.sessions.push(caller);

  expect(registry.isCallerTree(caller.id, caller.id)).toBeTrue();
});

test('it counts a session the caller sits under as in its tree', () => {
  const parent = buildMockSession();
  const caller = buildMockSession({ parent: parent.id });

  const registry = createSessionRegistry({
    fallback: buildMockAgentAdapter(),
    adapters: [],
    targets: [],
    targetErrors: [],
    callbacks: { onEvent: mock<() => void>() },
  });

  registry.sessions.push(parent, caller);

  expect(registry.isCallerTree(parent.id, caller.id)).toBeTrue();
});

test('it leaves a sub-session of the caller out of its tree', () => {
  const caller = buildMockSession();
  const child = buildMockSession({ parent: caller.id });

  const registry = createSessionRegistry({
    fallback: buildMockAgentAdapter(),
    adapters: [],
    targets: [],
    targetErrors: [],
    callbacks: { onEvent: mock<() => void>() },
  });

  registry.sessions.push(caller, child);

  expect(registry.isCallerTree(child.id, caller.id)).toBeFalse();
});

test('it leaves an unrelated session out of the caller tree', () => {
  const caller = buildMockSession();
  const other = buildMockSession();

  const registry = createSessionRegistry({
    fallback: buildMockAgentAdapter(),
    adapters: [],
    targets: [],
    targetErrors: [],
    callbacks: { onEvent: mock<() => void>() },
  });

  registry.sessions.push(caller, other);

  expect(registry.isCallerTree(other.id, caller.id)).toBeFalse();
});

test('it collects the sub-sessions of a session in list order', () => {
  const parent = buildMockSession();
  const first = buildMockSession({ parent: parent.id });
  const unrelated = buildMockSession();
  const second = buildMockSession({ parent: parent.id });

  const registry = createSessionRegistry({
    fallback: buildMockAgentAdapter(),
    adapters: [],
    targets: [],
    targetErrors: [],
    callbacks: { onEvent: mock<() => void>() },
  });

  registry.sessions.push(parent, first, unrelated, second);

  expect(registry.collectChildren(parent.id)).toStrictEqual([first, second]);
});

test('it resolves a pinned session to its pinned adapter after the adapters are replaced', () => {
  const pinned = buildMockAgentAdapter({ id: 'zai' });
  const replacement = buildMockAgentAdapter({ id: 'zai' });
  const session = buildMockSession({ agent: 'zai' });

  const registry = createSessionRegistry({
    fallback: null,
    adapters: [pinned],
    targets: [],
    targetErrors: [],
    callbacks: { onEvent: mock<() => void>() },
  });

  registry.pinAdapter(session, pinned);
  registry.replaceAdapters([replacement]);

  expect(registry.findSessionAdapter(session)).toBe(pinned);
  expect(registry.findAdapter('zai')).toBe(replacement);
});

test('it keeps resolving a pinned session whose adapter id left the adapters', () => {
  const pinned = buildMockAgentAdapter({ id: 'zai' });
  const session = buildMockSession({ agent: 'zai' });

  const registry = createSessionRegistry({
    fallback: null,
    adapters: [pinned],
    targets: [],
    targetErrors: [],
    callbacks: { onEvent: mock<() => void>() },
  });

  registry.pinAdapter(session, pinned);
  registry.replaceAdapters([]);

  expect(registry.findSessionAdapter(session)).toBe(pinned);
  expect(registry.findAdapter('zai')).toBeNull();
});

test('it resolves an unpinned session through the current adapters', () => {
  const current = buildMockAgentAdapter({ id: 'zai' });
  const session = buildMockSession({ agent: 'zai' });

  const registry = createSessionRegistry({
    fallback: null,
    adapters: [],
    targets: [],
    targetErrors: [],
    callbacks: { onEvent: mock<() => void>() },
  });

  registry.replaceAdapters([current]);

  expect(registry.findSessionAdapter(session)).toBe(current);
});

test('it drops the pin of a removed session', () => {
  const pinned = buildMockAgentAdapter({ id: 'zai' });
  const session = buildMockSession({ agent: 'zai' });

  const registry = createSessionRegistry({
    fallback: null,
    adapters: [pinned],
    targets: [],
    targetErrors: [],
    callbacks: { onEvent: mock<() => void>() },
  });

  registry.sessions.push(session);
  registry.pinAdapter(session, pinned);
  registry.replaceAdapters([]);
  registry.remove(session);

  expect(registry.findSessionAdapter(session)).toBeNull();
});

test('it keeps reporting a screen detector that only a pinned adapter provides', () => {
  const detecting = buildMockAgentAdapter({
    id: 'zai',
    screenDetector: { detectAttention: () => null, untilAgentStart: false },
  });

  const session = buildMockSession({ agent: 'zai' });

  const registry = createSessionRegistry({
    fallback: null,
    adapters: [detecting],
    targets: [],
    targetErrors: [],
    callbacks: { onEvent: mock<() => void>() },
  });

  registry.pinAdapter(session, detecting);
  registry.replaceAdapters([]);

  expect(registry.hasScreenDetector).toBeTrue();
});
