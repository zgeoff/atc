import { expect, test } from 'bun:test';
import { toSessionID } from '@atcx/contract';
import { buildMockSession } from '../test-utils/build-mock-session';
import { buildStubMemoryProvider } from '../test-utils/build-stub-memory-provider';
import { collectHostStateReads } from './collect-host-state-reads';

test('it reads the host of each idle headless session once, with every session on it', () => {
  const owner = buildMockSession({
    id: toSessionID('s-1'),
    mode: 'headless',
    keptHeadless: true,
    state: 'done',
    target: 'vm',
    vm: 'awake',
  });

  const child = buildMockSession({
    id: toSessionID('s-2'),
    mode: 'headless',
    keptHeadless: true,
    state: 'idle',
    target: 'vm',
    hostKey: toSessionID('s-1'),
    vm: 'unknown',
  });

  expect(collectHostStateReads([owner, child], () => true)).toStrictEqual({
    reads: [
      {
        hostKey: toSessionID('s-1'),
        target: 'vm',
        sessions: [
          { id: toSessionID('s-1'), vm: 'awake' },
          { id: toSessionID('s-2'), vm: 'unknown' },
        ],
      },
    ],
    awake: [],
    isWatching: true,
  });
});

test('it reads no host whose turn runs, and reports each other headless session on it as awake', () => {
  const running = buildMockSession({
    id: toSessionID('s-1'),
    mode: 'headless',
    keptHeadless: true,
    turnRunning: true,
    target: 'vm',
    vm: 'awake',
  });

  const idle = buildMockSession({
    id: toSessionID('s-2'),
    mode: 'headless',
    keptHeadless: true,
    target: 'vm',
    hostKey: toSessionID('s-1'),
    vm: 'asleep',
  });

  expect(collectHostStateReads([running, idle], () => true)).toStrictEqual({
    reads: [],
    awake: [toSessionID('s-2')],
    isWatching: true,
  });
});

test('it reads no host that a terminal session on it keeps awake', () => {
  const headless = buildMockSession({
    id: toSessionID('s-1'),
    mode: 'headless',
    keptHeadless: true,
    target: 'vm',
    vm: 'asleep',
  });

  const terminal = buildMockSession({
    id: toSessionID('s-2'),
    pty: buildStubMemoryProvider().spawnHarness({
      session: 's-2',
      host: 's-1',
      bin: 'agent',
      args: [],
      cwd: '/work',
      env: {},
      cols: 80,
      rows: 24,
    }),
    target: 'vm',
    hostKey: toSessionID('s-1'),
  });

  expect(collectHostStateReads([headless, terminal], () => true)).toStrictEqual({
    reads: [],
    awake: [toSessionID('s-1')],
    isWatching: true,
  });
});

test('it follows no host of a restored terminal session that lists as headless', () => {
  const session = buildMockSession({ mode: 'headless', target: 'vm', vm: 'asleep' });

  expect(collectHostStateReads([session], () => true)).toStrictEqual({
    reads: [],
    awake: [],
    isWatching: false,
  });
});

test('it reads no host of a terminal session', () => {
  const session = buildMockSession({ mode: 'pty', target: 'vm' });

  expect(collectHostStateReads([session], () => true)).toStrictEqual({
    reads: [],
    awake: [],
    isWatching: false,
  });
});

test("it reads no host that can't be read", () => {
  const session = buildMockSession({ mode: 'headless', keptHeadless: true, target: 'local' });

  expect(collectHostStateReads([session], () => false)).toStrictEqual({
    reads: [],
    awake: [],
    isWatching: false,
  });
});
