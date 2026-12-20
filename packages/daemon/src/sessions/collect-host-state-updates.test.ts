import { expect, test } from 'bun:test';
import { toSessionID } from '@atcx/contract';
import { buildMockSession } from '../test-utils/build-mock-session';
import { buildStubMemoryProvider } from '../test-utils/build-stub-memory-provider';
import { collectHostStateUpdates } from './collect-host-state-updates';

test('it updates each session the read covered whose host state is as the read found it', () => {
  const read = {
    hostKey: toSessionID('s-1'),
    target: 'vm',
    sessions: [
      { id: toSessionID('s-1'), vm: 'awake' as const },
      { id: toSessionID('s-2'), vm: 'unknown' as const },
    ],
  };

  const sessions = [
    buildMockSession({
      id: toSessionID('s-1'),
      mode: 'headless',
      keptHeadless: true,
      target: 'vm',
      vm: 'awake',
    }),
    buildMockSession({
      id: toSessionID('s-2'),
      mode: 'headless',
      keptHeadless: true,
      target: 'vm',
      hostKey: toSessionID('s-1'),
      vm: 'unknown',
    }),
  ];

  expect(collectHostStateUpdates(read, sessions)).toStrictEqual([
    toSessionID('s-1'),
    toSessionID('s-2'),
  ]);
});

test('it updates no session whose host state changed while the read was out', () => {
  const read = {
    hostKey: toSessionID('s-1'),
    target: 'vm',
    sessions: [
      { id: toSessionID('s-1'), vm: 'awake' as const },
      { id: toSessionID('s-2'), vm: 'unknown' as const },
    ],
  };

  const sessions = [
    buildMockSession({
      id: toSessionID('s-1'),
      mode: 'headless',
      keptHeadless: true,
      target: 'vm',
      vm: 'asleep',
    }),
  ];

  expect(collectHostStateUpdates(read, sessions)).toStrictEqual([]);
});

test('it updates no session on a host where a turn started during the read', () => {
  const read = {
    hostKey: toSessionID('s-1'),
    target: 'vm',
    sessions: [
      { id: toSessionID('s-1'), vm: 'awake' as const },
      { id: toSessionID('s-2'), vm: 'unknown' as const },
    ],
  };

  const sessions = [
    buildMockSession({
      id: toSessionID('s-1'),
      mode: 'headless',
      keptHeadless: true,
      target: 'vm',
      vm: 'awake',
    }),
    buildMockSession({
      id: toSessionID('s-2'),
      mode: 'headless',
      keptHeadless: true,
      turnRunning: true,
      target: 'vm',
      hostKey: toSessionID('s-1'),
      vm: 'unknown',
    }),
  ];

  expect(collectHostStateUpdates(read, sessions)).toStrictEqual([]);
});

test('it updates no session on a host where a terminal started during the read', () => {
  const read = {
    hostKey: toSessionID('s-1'),
    target: 'vm',
    sessions: [
      { id: toSessionID('s-1'), vm: 'awake' as const },
      { id: toSessionID('s-2'), vm: 'unknown' as const },
    ],
  };

  const sessions = [
    buildMockSession({
      id: toSessionID('s-1'),
      mode: 'headless',
      keptHeadless: true,
      target: 'vm',
      vm: 'awake',
    }),
    buildMockSession({
      id: toSessionID('s-3'),
      pty: buildStubMemoryProvider().spawnHarness({
        session: 's-3',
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
    }),
  ];

  expect(collectHostStateUpdates(read, sessions)).toStrictEqual([]);
});

test('it updates no session that became a terminal session during the read', () => {
  const read = {
    hostKey: toSessionID('s-1'),
    target: 'vm',
    sessions: [
      { id: toSessionID('s-1'), vm: 'awake' as const },
      { id: toSessionID('s-2'), vm: 'unknown' as const },
    ],
  };

  const sessions = [
    buildMockSession({ id: toSessionID('s-1'), mode: 'pty', target: 'vm', vm: 'awake' }),
  ];

  expect(collectHostStateUpdates(read, sessions)).toStrictEqual([]);
});
