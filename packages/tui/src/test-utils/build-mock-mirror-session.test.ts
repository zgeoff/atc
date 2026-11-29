import { expect, test } from 'bun:test';
import { buildMockMirrorSession } from './build-mock-mirror-session';

test('it builds a default mirror session', () => {
  const session = buildMockMirrorSession();

  expect(session).toStrictEqual({
    daemon: null,
    id: expect.toBeString(),
    name: expect.toBeString(),
    cwd: expect.toStartWith('/'),
    pinned: false,
    lastAttachedAt: expect.toBeNumber(),
    repoRoot: session.cwd,
    state: 'working',
    kind: null,
    progress: null,
    lastMsg: expect.toBeString(),
    statusRecords: [],
    createdAt: expect.toBeNumber(),
    mode: 'pty',
    alive: true,
    resumable: false,
    canEject: false,
    canDestroyHost: null,
    agent: 'claude',
    parent: null,
    target: 'local',
    place: { key: 'daemon:local:local', label: 'local' },
    model: null,
    harness: 'running',
    hostAsleep: false,
    stateSince: null,
  });
});

test('it applies overrides on top of the defaults', () => {
  expect(
    buildMockMirrorSession({
      id: 'worker',
      parent: 'wrangler',
      agent: 'grok',
      model: 'opus',
      harness: 'suspended',
      hostAsleep: false,
      stateSince: null,
    }),
  ).toStrictEqual({
    daemon: null,
    id: 'worker',
    name: expect.toBeString(),
    cwd: expect.toStartWith('/'),
    pinned: false,
    lastAttachedAt: expect.toBeNumber(),
    repoRoot: expect.toStartWith('/'),
    state: 'working',
    kind: null,
    progress: null,
    lastMsg: expect.toBeString(),
    statusRecords: [],
    createdAt: expect.toBeNumber(),
    mode: 'pty',
    alive: true,
    resumable: false,
    canEject: false,
    canDestroyHost: null,
    agent: 'grok',
    parent: 'wrangler',
    target: 'local',
    place: { key: 'daemon:local:local', label: 'local' },
    model: 'opus',
    harness: 'suspended',
    hostAsleep: false,
    stateSince: null,
  });
});
