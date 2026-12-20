import { expect, test } from 'bun:test';
import { toMirrorSession } from './to-mirror-session';

test('it round-trips a gateway agent id instead of coercing it to claude', () => {
  const mirror = toMirrorSession(
    {
      id: 's-1',
      name: 'work',
      cwd: '/repo',
      state: 'working',
      lastMsg: 'hi',
      createdAt: 1000,
      alive: true,
      agent: 'zai',
    },
    null,
  );

  expect(mirror).toStrictEqual({
    daemon: null,
    id: 's-1',
    name: 'work',
    cwd: '/repo',
    pinned: false,
    lastAttachedAt: 1000,
    repoRoot: '/repo',
    state: 'working',
    kind: null,
    progress: null,
    lastMsg: 'hi',
    statusRecords: [],
    createdAt: 1000,
    mode: 'pty',
    alive: true,
    resumable: false,
    canEject: false,
    canDestroyHost: null,
    agent: 'zai',
    parent: null,
    target: 'local',
    place: { key: 'daemon:local:local', label: 'local' },
    model: null,
    harness: 'running',
    hostAsleep: false,
    stateSince: null,
  });
});

test('it falls back the last attach time to the creation time when the descriptor omits it', () => {
  const mirror = toMirrorSession(
    {
      id: 's-1',
      name: 'work',
      cwd: '/repo',
      state: 'working',
      lastMsg: 'hi',
      createdAt: 4200,
      alive: true,
    },
    null,
  );

  expect(mirror).toStrictEqual({
    daemon: null,
    id: 's-1',
    name: 'work',
    cwd: '/repo',
    pinned: false,
    lastAttachedAt: 4200,
    repoRoot: '/repo',
    state: 'working',
    kind: null,
    progress: null,
    lastMsg: 'hi',
    statusRecords: [],
    createdAt: 4200,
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

test('it falls back the repository root to the working directory when the descriptor omits it', () => {
  const mirror = toMirrorSession(
    {
      id: 's-1',
      name: 'work',
      cwd: '/repo/nested',
      state: 'working',
      lastMsg: 'hi',
      createdAt: 1000,
      alive: true,
    },
    null,
  );

  expect(mirror).toStrictEqual({
    daemon: null,
    id: 's-1',
    name: 'work',
    cwd: '/repo/nested',
    pinned: false,
    lastAttachedAt: 1000,
    repoRoot: '/repo/nested',
    state: 'working',
    kind: null,
    progress: null,
    lastMsg: 'hi',
    statusRecords: [],
    createdAt: 1000,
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

test('it reads a session as a terminal session when the descriptor omits its kind', () => {
  const mirror = toMirrorSession(
    {
      id: 's-1',
      name: 'work',
      cwd: '/repo',
      state: 'working',
      lastMsg: 'hi',
      createdAt: 1000,
      alive: true,
    },
    null,
  );

  expect(mirror).toStrictEqual({
    daemon: null,
    id: 's-1',
    name: 'work',
    cwd: '/repo',
    pinned: false,
    lastAttachedAt: 1000,
    repoRoot: '/repo',
    state: 'working',
    kind: null,
    progress: null,
    lastMsg: 'hi',
    statusRecords: [],
    createdAt: 1000,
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

test('it keeps the parent when the descriptor carries one', () => {
  const mirror = toMirrorSession(
    {
      id: 's-1',
      name: 'work',
      cwd: '/repo',
      state: 'working',
      lastMsg: 'hi',
      createdAt: 1000,
      alive: true,
      parent: 's-0',
    },
    null,
  );

  expect(mirror).toStrictEqual({
    daemon: null,
    id: 's-1',
    name: 'work',
    cwd: '/repo',
    pinned: false,
    lastAttachedAt: 1000,
    repoRoot: '/repo',
    state: 'working',
    kind: null,
    progress: null,
    lastMsg: 'hi',
    statusRecords: [],
    createdAt: 1000,
    mode: 'pty',
    alive: true,
    resumable: false,
    canEject: false,
    canDestroyHost: null,
    agent: 'claude',
    parent: 's-0',
    target: 'local',
    place: { key: 'daemon:local:local', label: 'local' },
    model: null,
    harness: 'running',
    hostAsleep: false,
    stateSince: null,
  });
});

test('it reports no parent when the descriptor omits it', () => {
  const mirror = toMirrorSession(
    {
      id: 's-1',
      name: 'work',
      cwd: '/repo',
      state: 'working',
      lastMsg: 'hi',
      createdAt: 1000,
      alive: true,
    },
    null,
  );

  expect(mirror).toStrictEqual({
    daemon: null,
    id: 's-1',
    name: 'work',
    cwd: '/repo',
    pinned: false,
    lastAttachedAt: 1000,
    repoRoot: '/repo',
    state: 'working',
    kind: null,
    progress: null,
    lastMsg: 'hi',
    statusRecords: [],
    createdAt: 1000,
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

// A gateway session runs a Claude binary under another agent id, so the
// descriptor's own flag, not the agent id, decides whether its row offers
// the headless handoff.
test('it offers the headless handoff when the descriptor allows it', () => {
  const mirror = toMirrorSession(
    {
      id: 's-1',
      name: 'work',
      cwd: '/repo',
      state: 'working',
      lastMsg: 'hi',
      createdAt: 1000,
      alive: true,
      agent: 'zai',
      canEject: true,
    },
    null,
  );

  expect(mirror).toStrictEqual({
    daemon: null,
    id: 's-1',
    name: 'work',
    cwd: '/repo',
    pinned: false,
    lastAttachedAt: 1000,
    repoRoot: '/repo',
    state: 'working',
    kind: null,
    progress: null,
    lastMsg: 'hi',
    statusRecords: [],
    createdAt: 1000,
    mode: 'pty',
    alive: true,
    resumable: false,
    canEject: true,
    canDestroyHost: null,
    agent: 'zai',
    parent: null,
    target: 'local',
    place: { key: 'daemon:local:local', label: 'local' },
    model: null,
    harness: 'running',
    hostAsleep: false,
    stateSince: null,
  });
});

test('it withholds the headless handoff when the descriptor omits it', () => {
  const mirror = toMirrorSession(
    {
      id: 's-1',
      name: 'work',
      cwd: '/repo',
      state: 'working',
      lastMsg: 'hi',
      createdAt: 1000,
      alive: true,
    },
    null,
  );

  expect(mirror).toStrictEqual({
    daemon: null,
    id: 's-1',
    name: 'work',
    cwd: '/repo',
    pinned: false,
    lastAttachedAt: 1000,
    repoRoot: '/repo',
    state: 'working',
    kind: null,
    progress: null,
    lastMsg: 'hi',
    statusRecords: [],
    createdAt: 1000,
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

test('it reads the target from the descriptor locator', () => {
  const mirror = toMirrorSession(
    {
      id: 's-1',
      name: 'work',
      cwd: '/repo',
      state: 'working',
      lastMsg: 'hi',
      createdAt: 1000,
      alive: true,
      locator: { daemonID: 'd-1', targetID: 'remote-vm-box' },
    },
    null,
  );

  expect(mirror).toStrictEqual({
    daemon: null,
    id: 's-1',
    name: 'work',
    cwd: '/repo',
    pinned: false,
    lastAttachedAt: 1000,
    repoRoot: '/repo',
    state: 'working',
    kind: null,
    progress: null,
    lastMsg: 'hi',
    statusRecords: [],
    createdAt: 1000,
    mode: 'pty',
    alive: true,
    resumable: false,
    canEject: false,
    canDestroyHost: null,
    agent: 'claude',
    parent: null,
    target: 'remote-vm-box',
    place: { key: 'daemon:local:remote-vm-box', label: 'remote-vm-box' },
    model: null,
    harness: 'running',
    hostAsleep: false,
    stateSince: null,
  });
});

test('it falls back the target to local when the descriptor carries no locator', () => {
  const mirror = toMirrorSession(
    {
      id: 's-1',
      name: 'work',
      cwd: '/repo',
      state: 'working',
      lastMsg: 'hi',
      createdAt: 1000,
      alive: true,
    },
    null,
  );

  expect(mirror).toStrictEqual({
    daemon: null,
    id: 's-1',
    name: 'work',
    cwd: '/repo',
    pinned: false,
    lastAttachedAt: 1000,
    repoRoot: '/repo',
    state: 'working',
    kind: null,
    progress: null,
    lastMsg: 'hi',
    statusRecords: [],
    createdAt: 1000,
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

test('it keeps the model the session was spawned with', () => {
  const mirror = toMirrorSession(
    {
      id: 's-1',
      name: 'work',
      cwd: '/repo',
      state: 'working',
      lastMsg: 'hi',
      createdAt: 1000,
      alive: true,
      model: 'opus',
    },
    null,
  );

  expect(mirror).toStrictEqual({
    daemon: null,
    id: 's-1',
    name: 'work',
    cwd: '/repo',
    pinned: false,
    lastAttachedAt: 1000,
    repoRoot: '/repo',
    state: 'working',
    kind: null,
    progress: null,
    lastMsg: 'hi',
    statusRecords: [],
    createdAt: 1000,
    mode: 'pty',
    alive: true,
    resumable: false,
    canEject: false,
    canDestroyHost: null,
    agent: 'claude',
    parent: null,
    target: 'local',
    place: { key: 'daemon:local:local', label: 'local' },
    model: 'opus',
    harness: 'running',
    hostAsleep: false,
    stateSince: null,
  });
});

test('it reports no model when the descriptor omits it', () => {
  const mirror = toMirrorSession(
    {
      id: 's-1',
      name: 'work',
      cwd: '/repo',
      state: 'working',
      lastMsg: 'hi',
      createdAt: 1000,
      alive: true,
    },
    null,
  );

  expect(mirror).toStrictEqual({
    daemon: null,
    id: 's-1',
    name: 'work',
    cwd: '/repo',
    pinned: false,
    lastAttachedAt: 1000,
    repoRoot: '/repo',
    state: 'working',
    kind: null,
    progress: null,
    lastMsg: 'hi',
    statusRecords: [],
    createdAt: 1000,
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

test('it reads the harness layer of the descriptor lifecycle', () => {
  const mirror = toMirrorSession(
    {
      id: 's-1',
      name: 'work',
      cwd: '/repo',
      state: 'working',
      lastMsg: 'hi',
      createdAt: 1000,
      alive: false,
      lifecycle: { desired: 'sleep', vm: 'asleep', harness: 'suspended', attachment: 'detached' },
    },
    null,
  );

  expect(mirror).toStrictEqual({
    daemon: null,
    id: 's-1',
    name: 'work',
    cwd: '/repo',
    pinned: false,
    lastAttachedAt: 1000,
    repoRoot: '/repo',
    state: 'working',
    kind: null,
    progress: null,
    lastMsg: 'hi',
    statusRecords: [],
    createdAt: 1000,
    mode: 'pty',
    alive: false,
    resumable: false,
    canEject: false,
    canDestroyHost: null,
    agent: 'claude',
    parent: null,
    target: 'local',
    place: { key: 'daemon:local:local', label: 'local' },
    model: null,
    harness: 'suspended',
    hostAsleep: true,
    stateSince: null,
  });
});

test('it keeps a headless session between turns open, with its exited harness and sleeping host', () => {
  const mirror = toMirrorSession(
    {
      id: 's-1',
      name: 'work',
      cwd: '/repo',
      state: 'done',
      lastMsg: 'headless turn done',
      createdAt: 1000,
      mode: 'headless',
      alive: false,
      lifecycle: { desired: 'run', vm: 'asleep', harness: 'exited', attachment: 'local' },
    },
    null,
  );

  expect(mirror).toStrictEqual({
    daemon: null,
    id: 's-1',
    name: 'work',
    cwd: '/repo',
    pinned: false,
    lastAttachedAt: 1000,
    repoRoot: '/repo',
    state: 'done',
    kind: null,
    progress: null,
    lastMsg: 'headless turn done',
    statusRecords: [],
    createdAt: 1000,
    mode: 'headless',
    alive: true,
    resumable: false,
    canEject: false,
    canDestroyHost: null,
    agent: 'claude',
    parent: null,
    target: 'local',
    place: { key: 'daemon:local:local', label: 'local' },
    model: null,
    harness: 'exited',
    hostAsleep: true,
    stateSince: null,
  });
});

test('it reads a killed headless session as not alive while its stopped process still exits', () => {
  const mirror = toMirrorSession(
    {
      id: 's-1',
      name: 'work',
      cwd: '/repo',
      state: 'exited',
      lastMsg: 'killed',
      createdAt: 1000,
      mode: 'headless',
      alive: true,
      lifecycle: { desired: 'stop', vm: 'none', harness: 'running', attachment: 'local' },
    },
    null,
  );

  expect(mirror).toStrictEqual({
    daemon: null,
    id: 's-1',
    name: 'work',
    cwd: '/repo',
    pinned: false,
    lastAttachedAt: 1000,
    repoRoot: '/repo',
    state: 'exited',
    kind: null,
    progress: null,
    lastMsg: 'killed',
    statusRecords: [],
    createdAt: 1000,
    mode: 'headless',
    alive: false,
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

test('it reads an exited harness from a dead session when the descriptor omits the lifecycle', () => {
  const mirror = toMirrorSession(
    {
      id: 's-1',
      name: 'work',
      cwd: '/repo',
      state: 'working',
      lastMsg: 'hi',
      createdAt: 1000,
      alive: false,
    },
    null,
  );

  expect(mirror).toStrictEqual({
    daemon: null,
    id: 's-1',
    name: 'work',
    cwd: '/repo',
    pinned: false,
    lastAttachedAt: 1000,
    repoRoot: '/repo',
    state: 'working',
    kind: null,
    progress: null,
    lastMsg: 'hi',
    statusRecords: [],
    createdAt: 1000,
    mode: 'pty',
    alive: false,
    resumable: false,
    canEject: false,
    canDestroyHost: null,
    agent: 'claude',
    parent: null,
    target: 'local',
    place: { key: 'daemon:local:local', label: 'local' },
    model: null,
    harness: 'exited',
    hostAsleep: false,
    stateSince: null,
  });
});

test('it reads a running harness from a live session when the descriptor omits the lifecycle', () => {
  const mirror = toMirrorSession(
    {
      id: 's-1',
      name: 'work',
      cwd: '/repo',
      state: 'working',
      lastMsg: 'hi',
      createdAt: 1000,
      alive: true,
    },
    null,
  );

  expect(mirror).toStrictEqual({
    daemon: null,
    id: 's-1',
    name: 'work',
    cwd: '/repo',
    pinned: false,
    lastAttachedAt: 1000,
    repoRoot: '/repo',
    state: 'working',
    kind: null,
    progress: null,
    lastMsg: 'hi',
    statusRecords: [],
    createdAt: 1000,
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

test('it returns null for a descriptor missing a required field, rather than throwing', () => {
  expect(
    toMirrorSession(
      {
        id: 's-1',
        cwd: '/repo',
        state: 'working',
        lastMsg: 'hi',
        createdAt: 1000,
        alive: true,
      },
      null,
    ),
  ).toBeNull();
});

test('it shows a state it does not know as unknown', () => {
  const mirror = toMirrorSession(
    {
      id: 's-1',
      name: 'work',
      cwd: '/repo',
      state: 'hibernating',
      lastMsg: 'hi',
      createdAt: 1000,
      alive: true,
    },
    null,
  );

  expect(mirror?.state).toBe('unknown');
});

test.each([
  { title: 'true when the descriptor sends true', sent: true, expected: true },
  { title: 'false when the descriptor sends false', sent: false, expected: false },
  { title: 'null when the descriptor sends none', sent: undefined, expected: null },
])('#toMirrorSession gives canDestroyHost $title', (row) => {
  const mirror = toMirrorSession(
    {
      id: 's-1',
      name: 'work',
      cwd: '/repo',
      state: 'working',
      lastMsg: 'hi',
      createdAt: 1000,
      alive: true,
      canDestroyHost: row.sent,
    },
    null,
  );

  expect(mirror?.canDestroyHost).toBe(row.expected);
});

test('it reads the wait kind, the progress and the records of a descriptor', () => {
  const mirror = toMirrorSession(
    {
      id: 's-1',
      name: 'work',
      cwd: '/repo',
      state: 'blocked',
      kind: 'auth',
      progress: 30,
      lastMsg: 'sign in',
      statusRecords: [
        { id: 'build/test', state: 'working', progress: 5, title: 'Tests' },
        { id: 'bad', state: 'unknown' },
      ],
      createdAt: 1000,
      alive: true,
    },
    null,
  );

  expect([mirror?.kind, mirror?.progress, mirror?.statusRecords]).toStrictEqual([
    'auth',
    30,
    [
      {
        id: 'build/test',
        state: 'working',
        kind: null,
        progress: 5,
        title: 'Tests',
        message: null,
      },
    ],
  ]);
});
