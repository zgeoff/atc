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
      turnRunning: false,
      endUnconfirmed: true,
    }),
  ).toStrictEqual({ desired: 'run', vm: 'none', harness: 'running', attachment: 'local' });
});

test('it reports a headless session whose turn runs as a running harness', () => {
  expect(
    buildSessionLifecycle({
      desired: 'run',
      vm: 'awake',
      attachment: 'local',
      suspended: false,
      hasHarness: false,
      mode: 'headless',
      turnRunning: true,
      endUnconfirmed: false,
    }),
  ).toStrictEqual({ desired: 'run', vm: 'awake', harness: 'running', attachment: 'local' });
});

test('it reports a headless session between turns on a sleeping host as an exited harness', () => {
  expect(
    buildSessionLifecycle({
      desired: 'run',
      vm: 'asleep',
      attachment: 'local',
      suspended: false,
      hasHarness: false,
      mode: 'headless',
      turnRunning: false,
      endUnconfirmed: false,
    }),
  ).toStrictEqual({
    desired: 'run',
    vm: 'asleep',
    harness: 'exited',
    attachment: 'local',
    endConfirmed: true,
  });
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
      turnRunning: false,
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
      turnRunning: false,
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
      turnRunning: false,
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
      turnRunning: false,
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
