import { expect, test } from 'claude-code/testing';
import type { BridgeHost, BridgeState } from './bridge-state.ts';
import { runTap } from './run-tap.ts';

test('it logs a tap whose spawn throws and waits to start it again', async () => {
  const logs: string[] = [];
  const waits: number[] = [];

  const host: BridgeHost = {
    process: {
      run: () => Promise.reject(new Error('the tap runs no command')),
      spawn: () => {
        throw new Error('spawn refused');
      },
    },
    ui: {
      log: (message) => {
        logs.push(message);
      },
    },
    clock: {
      sleep: (ms) => {
        waits.push(ms);

        return waits.length < 2 ? Promise.resolve() : Promise.reject(new Error('mod unloaded'));
      },
    },
    prompt: { submit: () => Promise.reject(new Error('the tap submits no prompt')) },
    session: { append: () => Promise.reject(new Error('the tap appends no row')) },
  };

  const state: BridgeState = {
    sessionID: 's-1',
    runningTurnID: null,
    stepHold: null,
    delivering: Promise.resolve(),
    reporting: Promise.resolve(),
    tapping: Promise.resolve(),
    awaitingTurn: new Map(),
    carried: new Map(),
    unseen: new Set(),
    unseenNotices: new Map(),
    shownNotices: new Set(),
  };

  await runTap(host, state, 's-1');

  expect(logs).toStrictEqual([
    'atc-bridge: atc tap failed (Error: spawn refused); starting it again in 1000ms',
    'atc-bridge: atc tap failed (Error: spawn refused); starting it again in 2000ms',
  ]);

  expect(waits).toStrictEqual([1000, 2000]);
});
