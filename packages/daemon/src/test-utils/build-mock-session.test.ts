import { expect, test } from 'bun:test';
import { toSessionID } from '@atcx/contract';
import { buildMockSession } from './build-mock-session';

test('it builds a default session record', () => {
  const session = buildMockSession();

  expect(session).toStrictEqual({
    id: expect.toBeString(),
    name: expect.toBeString(),
    cwd: expect.toStartWith('/'),
    mode: 'pty',
    pty: null,
    turnRunning: false,
    state: 'exited',
    lastMsg: '',
    agent: 'claude',
    pinned: false,
    lastAttachedAt: expect.toBeNumber(),
    repoRoot: session.cwd,
    namedBy: 'auto',
    createdAt: expect.toBeNumber(),
    parent: null,
    spawner: null,
    target: 'local',
    targetIdentity: 'local-pty:test',
    withheldEnv: [],
    desired: 'run',
    vm: 'none',
    attachment: 'local',
    suspended: false,
    hostKey: session.id,
    bridgeEpoch: 0,
  });
});

test('it keys the default host by an overridden id', () => {
  const session = buildMockSession({ id: toSessionID('s-1') });

  expect(session).toStrictEqual({
    id: toSessionID('s-1'),
    name: expect.toBeString(),
    cwd: expect.toStartWith('/'),
    mode: 'pty',
    pty: null,
    turnRunning: false,
    state: 'exited',
    lastMsg: '',
    agent: 'claude',
    pinned: false,
    lastAttachedAt: expect.toBeNumber(),
    repoRoot: session.cwd,
    namedBy: 'auto',
    createdAt: expect.toBeNumber(),
    parent: null,
    spawner: null,
    target: 'local',
    targetIdentity: 'local-pty:test',
    withheldEnv: [],
    desired: 'run',
    vm: 'none',
    attachment: 'local',
    suspended: false,
    hostKey: toSessionID('s-1'),
    bridgeEpoch: 0,
  });
});

test('it applies overrides on top of the defaults', () => {
  const session = buildMockSession({ state: 'working', parent: toSessionID('s-parent') });

  expect(session).toStrictEqual({
    id: expect.toBeString(),
    name: expect.toBeString(),
    cwd: expect.toStartWith('/'),
    mode: 'pty',
    pty: null,
    turnRunning: false,
    state: 'working',
    lastMsg: '',
    agent: 'claude',
    pinned: false,
    lastAttachedAt: expect.toBeNumber(),
    repoRoot: session.cwd,
    namedBy: 'auto',
    createdAt: expect.toBeNumber(),
    parent: toSessionID('s-parent'),
    spawner: null,
    target: 'local',
    targetIdentity: 'local-pty:test',
    withheldEnv: [],
    desired: 'run',
    vm: 'none',
    attachment: 'local',
    suspended: false,
    hostKey: session.id,
    bridgeEpoch: 0,
  });
});
