import type { ScreenMenu } from '@atc/plugin-api';
import type { Dims } from './create-attach-registry';
import type { ScreenModel } from './create-screen-model';
import { createSessionInputQueue } from './create-session-input-queue';
import type { SessionInputQueue } from './create-session-input-queue';
import { createStatusRecords } from './create-status-records';
import type { StatusRecords } from './create-status-records';
import { createStatusScanner } from './create-status-scanner';
import type { StatusScanner } from './create-status-scanner';

interface HeadlessTurnRun {
  // Ends the turn as stopped.
  readonly stop: () => void;

  // Ends the run and records no end, so a daemon restart leaves the turn open.
  readonly abandon: () => void;
}

export interface SessionRuntime {
  screen: ScreenModel | null;

  seq: number;

  lastOutputAt: number;

  wholeMenu: ScreenMenu | null;

  dims: Dims | null;

  readonly input: SessionInputQueue;

  cancelResize: (() => void) | undefined;

  cancelDetect: (() => void) | undefined;

  headlessRun: HeadlessTurnRun | null;

  // The runner reports no exit, and a turn's result or stop arrives before its process ends.
  // The process may still run in the session's folders.
  headlessStarted: boolean;

  pendingEject: (() => void) | null;

  bootWaiter: (() => void) | null;

  pendingLastUsed: boolean;

  startedAt: number | null;

  // No hook report closes a blocked state set from the screen, since the agent
  // runs no hook before its start.
  needsYouFromScreen: boolean;

  doneMsgUnderScreen: string | null;

  needsInputUnrecorded: boolean;

  // A tap that dropped after attaching may be restarting, so the inbox stays open for it.
  tapAttached: boolean;

  hasAgentHookLines: boolean;

  readonly statusScanner: StatusScanner;

  readonly statusRecords: StatusRecords;

  harnessState: unknown;

  readonly resetBoot: (dims: Dims) => void;

  // The agent's process ended: its unfinished status records go.
  readonly endProcess: () => void;

  readonly dispose: () => void;

  readonly stopHeadlessRun: () => void;
}

export function createSessionRuntime(): SessionRuntime {
  const runtime: SessionRuntime = {
    screen: null,

    seq: 0,

    lastOutputAt: 0,

    wholeMenu: null,

    dims: null,

    input: createSessionInputQueue(),

    cancelResize: undefined,

    cancelDetect: undefined,

    headlessRun: null,

    headlessStarted: false,

    pendingEject: null,

    bootWaiter: null,

    pendingLastUsed: false,

    startedAt: null,

    needsYouFromScreen: false,

    doneMsgUnderScreen: null,

    needsInputUnrecorded: false,

    tapAttached: false,

    hasAgentHookLines: false,

    statusScanner: createStatusScanner(),

    statusRecords: createStatusRecords(),

    harnessState: undefined,

    resetBoot: (dims) => {
      runtime.dims = dims;
      runtime.startedAt = null;
      runtime.needsYouFromScreen = false;
      runtime.doneMsgUnderScreen = null;
      runtime.needsInputUnrecorded = false;
      runtime.tapAttached = false;
      runtime.hasAgentHookLines = false;

      runtime.statusScanner.reset();
      runtime.statusRecords.reset();

      runtime.harnessState = undefined;
      runtime.wholeMenu = null;
    },

    endProcess: () => {
      runtime.statusRecords.dropUnfinished();
    },

    dispose: () => {
      runtime.cancelResize?.();
      runtime.cancelDetect?.();
      runtime.cancelResize = undefined;
      runtime.cancelDetect = undefined;
      runtime.screen?.stop();
      runtime.screen = null;
      runtime.headlessRun?.abandon();
      runtime.headlessRun = null;
      runtime.pendingEject?.();
      runtime.pendingEject = null;
      runtime.bootWaiter?.();
      runtime.bootWaiter = null;
    },

    stopHeadlessRun: () => {
      runtime.headlessRun?.stop();
      runtime.headlessRun = null;
    },
  };

  return runtime;
}
