import { expect, test } from 'bun:test';
import { buildSessionLifecycle } from './build-session-lifecycle';

test('it reports a harness that holds a terminal as running with no end flag', () => {
  expect(
    buildSessionLifecycle({
      desired: 'run',
      vm: 'none',
      attachment: 'local',
      suspended: false,
      hasHarness: true,
      mode: 'pty',
      state: 'blocked',
      endUnconfirmed: true,
    }),
  ).toStrictEqual({ desired: 'run', vm: 'none', harness: 'running', attachment: 'local' });
});

test('it reports a live headless run as a running harness', () => {
  expect(
    buildSessionLifecycle({
      desired: 'run',
      vm: 'none',
      attachment: 'local',
      suspended: false,
      hasHarness: false,
      mode: 'headless',
      state: 'working',
      endUnconfirmed: false,
    }),
  ).toStrictEqual({ desired: 'run', vm: 'none', harness: 'running', attachment: 'local' });
});

test('it reports a harness kept inside a sleeping host as suspended with no end flag', () => {
  expect(
    buildSessionLifecycle({
      desired: 'sleep',
      vm: 'asleep',
      attachment: 'detached',
      suspended: true,
      hasHarness: false,
      mode: 'pty',
      state: 'exited',
      endUnconfirmed: true,
    }),
  ).toStrictEqual({ desired: 'sleep', vm: 'asleep', harness: 'suspended', attachment: 'detached' });
});

test('it reports a harness whose host never went to sleep as an exit atc saw', () => {
  expect(
    buildSessionLifecycle({
      desired: 'sleep',
      vm: 'awake',
      attachment: 'detached',
      suspended: false,
      hasHarness: false,
      mode: 'pty',
      state: 'exited',
      endUnconfirmed: false,
    }),
  ).toStrictEqual({
    desired: 'sleep',
    vm: 'awake',
    harness: 'exited',
    attachment: 'detached',
    endConfirmed: true,
  });
});

test('it reports a harness that ended on the daemon machine as exited and confirmed', () => {
  expect(
    buildSessionLifecycle({
      desired: 'run',
      vm: 'none',
      attachment: 'local',
      suspended: false,
      hasHarness: false,
      mode: 'pty',
      state: 'exited',
      endUnconfirmed: false,
    }),
  ).toStrictEqual({
    desired: 'run',
    vm: 'none',
    harness: 'exited',
    attachment: 'local',
    endConfirmed: true,
  });
});

test('it reports an end atc did not see as exited and unconfirmed', () => {
  expect(
    buildSessionLifecycle({
      desired: 'run',
      vm: 'unknown',
      attachment: 'detached',
      suspended: false,
      hasHarness: false,
      mode: 'pty',
      state: 'exited',
      endUnconfirmed: true,
    }),
  ).toStrictEqual({
    desired: 'run',
    vm: 'unknown',
    harness: 'exited',
    attachment: 'detached',
    endConfirmed: false,
  });
});
