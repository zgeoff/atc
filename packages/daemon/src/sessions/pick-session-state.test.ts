import { expect, test } from 'bun:test';
import { pickSessionState } from './pick-session-state';

test('it lists a running harness with the attention its hooks reported', () => {
  expect(
    pickSessionState(
      'pty',
      { desired: 'run', vm: 'none', harness: 'running', attachment: 'local' },
      'blocked',
    ),
  ).toStrictEqual('blocked');
});

test('it lists a suspended harness as exited whatever its last attention was', () => {
  expect(
    pickSessionState(
      'pty',
      { desired: 'sleep', vm: 'asleep', harness: 'suspended', attachment: 'detached' },
      'done',
    ),
  ).toStrictEqual('exited');
});

test('it lists an exited harness as exited whatever its last attention was', () => {
  expect(
    pickSessionState(
      'pty',
      { desired: 'run', vm: 'none', harness: 'exited', attachment: 'local' },
      'working',
    ),
  ).toStrictEqual('exited');
});

test('it lists a headless session between turns with its own state', () => {
  expect(
    pickSessionState(
      'headless',
      { desired: 'run', vm: 'asleep', harness: 'exited', attachment: 'local' },
      'done',
    ),
  ).toStrictEqual('done');
});
