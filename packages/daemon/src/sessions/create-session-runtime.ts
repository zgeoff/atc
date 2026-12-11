import type { ScreenMenu } from '@atc/plugin-api';
import type { TurnFailure } from '@atcx/contract';
import type { Dims } from './create-attach-registry';
import type { ScreenModel } from './create-screen-model';
import { createSessionInputQueue } from './create-session-input-queue';
import type { SessionInputQueue } from './create-session-input-queue';
import { createStatusRecords } from './create-status-records';
import type { StatusRecords } from './create-status-records';
import { createStatusScanner } from './create-status-scanner';
import type { StatusScanner } from './create-status-scanner';
import type { LaterTurns } from './types';

interface HeadlessTurnRun {
  // Ends the turn and every queued turn as stopped, and resolves once the turn's process exits.
  readonly stop: (laterTurns: LaterTurns) => Promise<void>;

  // Ends the run and records no end, so a daemon restart finds the turn and the queued ones open.
  readonly abandon: () => void;
}

interface CurrentTurn {
  readonly number: number;
  readonly token: string;
}

interface QueuedTurn {
  readonly number: number;
  readonly prompt: string;

  // A turn runs only once the store holds it, so a resend under its key cannot run it twice.
  isStored: boolean;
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

  // The running headless turn and the token minted for it alone; null between turns, so a
  // process that outlived its turn reaches no session store.
  currentTurn: CurrentTurn | null;

  // The failure that ended the session's last headless turn; null after any other end. It lives
  // only in memory, so a restart forgets it.
  lastTurnFailure: TurnFailure | null;

  // The turns submitted while a turn runs, in the order they run.
  readonly queuedTurns: QueuedTurn[];

  // The number of the turn a terminal runs, from its prompt to its end; null between turns.
  typedTurn: number | null;

  // A stop kills a turn's process without waiting for its exit, so the process may still run in
  // the session's folders.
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

  // The run stays until its process exits, so no other turn starts while the process runs.
  readonly stopHeadlessRun: (laterTurns: LaterTurns) => Promise<void>;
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

    currentTurn: null,

    lastTurnFailure: null,

    queuedTurns: [],

    typedTurn: null,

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

    stopHeadlessRun: (laterTurns) => runtime.headlessRun?.stop(laterTurns) ?? Promise.resolve(),
  };

  return runtime;
}
