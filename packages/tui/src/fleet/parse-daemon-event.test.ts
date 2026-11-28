import { expect, test } from 'bun:test';
import type { EventMsg } from '@atc/protocol/wire';
import { parseDaemonEvent } from './parse-daemon-event';

test('it parses a SessionAdded event into a mirror session', () => {
  const raw: EventMsg = {
    version: 4,
    ev: 'SessionAdded',
    session: {
      id: 's-1',
      name: 'work',
      cwd: '/repo',
      state: 'working',
      lastMsg: 'hi',
      createdAt: 1000,
      alive: true,
    },
  };

  const event = parseDaemonEvent(raw, null);

  expect(event).toStrictEqual({
    ev: 'SessionAdded',
    session: {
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
    },
  });
});

test('it parses a SessionState event into a mirror session', () => {
  const raw: EventMsg = {
    version: 4,
    ev: 'SessionState',
    session: {
      id: 's-1',
      name: 'work',
      cwd: '/repo',
      state: 'blocked',
      lastMsg: 'hi',
      createdAt: 1000,
      alive: true,
    },
  };

  const event = parseDaemonEvent(raw, null);

  expect(event).toStrictEqual({
    ev: 'SessionState',
    session: {
      daemon: null,
      id: 's-1',
      name: 'work',
      cwd: '/repo',
      pinned: false,
      lastAttachedAt: 1000,
      repoRoot: '/repo',
      state: 'blocked',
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
    },
  });
});

test('it parses a SessionRenamed event', () => {
  const raw: EventMsg = {
    version: 4,
    ev: 'SessionRenamed',
    sessionID: 's-1',
    name: 'auth-bug',
    namedBy: 'agent',
  };

  const event = parseDaemonEvent(raw, null);

  expect(event).toStrictEqual({
    ev: 'SessionRenamed',
    sessionID: 's-1',
    name: 'auth-bug',
    namedBy: 'agent',
  });
});

test('it parses a SessionRemoved event', () => {
  const event = parseDaemonEvent({ version: 4, ev: 'SessionRemoved', sessionID: 's-1' }, null);

  expect(event).toStrictEqual({ ev: 'SessionRemoved', sessionID: 's-1' });
});

test('it parses a SessionResized event', () => {
  const event = parseDaemonEvent(
    {
      version: 4,
      ev: 'SessionResized',
      sessionID: 's-1',
      cols: 80,
      rows: 24,
    },
    null,
  );

  expect(event).toStrictEqual({ ev: 'SessionResized', sessionID: 's-1', cols: 80, rows: 24 });
});

test('it parses a SessionOutput event', () => {
  const raw: EventMsg = {
    version: 4,
    ev: 'SessionOutput',
    sessionID: 's-1',
    seq: 41,
    data: '\u001B[1mhello\u001B[0m',
  };

  const event = parseDaemonEvent(raw, null);

  expect(event).toStrictEqual({
    ev: 'SessionOutput',
    sessionID: 's-1',
    seq: 41,
    data: '\u001B[1mhello\u001B[0m',
  });
});

test('it parses a SessionDesync event', () => {
  const event = parseDaemonEvent(
    {
      version: 4,
      ev: 'SessionDesync',
      sessionID: 's-1',
      dropped: 512,
    },
    null,
  );

  expect(event).toStrictEqual({ ev: 'SessionDesync', sessionID: 's-1', dropped: 512 });
});

test('it parses a PermissionRequested event', () => {
  const raw: EventMsg = {
    version: 4,
    ev: 'PermissionRequested',
    request: 'r-1',
    sessionID: 's-1',
    message: 'allow file write?',
    respondable: true,
  };

  const event = parseDaemonEvent(raw, null);

  expect(event).toStrictEqual({
    ev: 'PermissionRequested',
    request: 'r-1',
    sessionID: 's-1',
    message: 'allow file write?',
    respondable: true,
  });
});

test('it parses a PermissionResolved event', () => {
  const event = parseDaemonEvent(
    {
      version: 4,
      ev: 'PermissionResolved',
      request: 'r-1',
      decision: 'allow',
    },
    null,
  );

  expect(event).toStrictEqual({ ev: 'PermissionResolved', request: 'r-1', decision: 'allow' });
});

test('it still parses a known event that carries extra fields', () => {
  const raw: EventMsg = {
    version: 4,
    ev: 'SessionRemoved',
    sessionID: 's-1',
    reason: 'killed',
    unexpected: { nested: true },
  };

  const event = parseDaemonEvent(raw, null);

  expect(event).toStrictEqual({ ev: 'SessionRemoved', sessionID: 's-1' });
});

test('it misses on an unknown event kind instead of throwing', () => {
  const event = parseDaemonEvent({ version: 4, ev: 'session.teleported', sessionID: 's-1' }, null);

  expect(event).toBeNull();
});

test('it misses on a known event kind with a missing required field', () => {
  const event = parseDaemonEvent(
    {
      version: 4,
      ev: 'SessionRenamed',
      sessionID: 's-1',
      namedBy: 'agent',
    },
    null,
  );

  expect(event).toBeNull();
});

test('it misses on a SessionAdded event whose session descriptor is malformed', () => {
  const raw: EventMsg = {
    version: 4,
    ev: 'SessionAdded',
    session: {
      id: 's-1',
      cwd: '/repo',
      state: 'working',
      lastMsg: 'hi',
      createdAt: 1000,
      alive: true,
    },
  };

  const event = parseDaemonEvent(raw, null);

  expect(event).toBeNull();
});

test('it skips an event kind it does not know', () => {
  expect(
    parseDaemonEvent({ version: 15, ev: 'SessionTeleported', sessionID: 's-1' }, null),
  ).toBeNull();
});

test('it shows a rename by a namer it does not know as unknown', () => {
  expect(
    parseDaemonEvent(
      { version: 15, ev: 'SessionRenamed', sessionID: 's-1', name: 'work', namedBy: 'oracle' },
      null,
    ),
  ).toStrictEqual({ ev: 'SessionRenamed', sessionID: 's-1', name: 'work', namedBy: 'unknown' });
});
