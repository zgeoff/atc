import type { ScreenMenu } from '@atc/plugin-api';
import type { TurnEnd } from '@atcx/contract';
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

interface QueuedTurn {
  readonly number: number;
  readonly prompt: string;

  // An eject's handoff prompt, which only the headless run takes, so a prompt typed into the
  // terminal before the kill cannot take its turn.
  readonly isHandoff: boolean;

  // A turn runs only once the store holds it, so a resend under its key cannot run it twice.
  isStored: boolean;

  // An end that came before the store held the turn, which has no row to end until then.
  endOnStore?: TurnEnd;
}

interface PendingEject {
  // Starts the queue.
  readonly settle: () => void;

  // Ends the handoff turn and every queued turn as stopped, and keeps the hold.
  readonly stop: () => void;

  // For a daemon that shuts down, whose restore ends the stored turns as lost.
  readonly cancel: () => void;

  // Holds the queue through a terminal launch, which neither the timeout nor the session-end report
  // can end. The answer ends the launch, and ends the queued turns when the terminal runs.
  readonly adopt: () => (isAdopted: boolean) => void;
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

  // The turns submitted while a turn runs, in the order they run.
  readonly queuedTurns: QueuedTurn[];

  // The ends of queued turns that left the queue but whose row the store failed to end, which the
  // next touch of the queue writes again.
  readonly unwrittenEnds: { readonly number: number; readonly end: TurnEnd }[];

  // The number of the turn a terminal runs, from its prompt to its end; null between turns.
  typedTurn: number | null;

  // A stop kills a turn's process without waiting for its exit, so the process may still run in
  // the session's folders.
  headlessStarted: boolean;

  // Set from an eject until its terminal's process has ended, and no headless turn starts while
  // it is set.
  pendingEject: PendingEject | null;

  // Set while an eject stores its handoff turn. A line submitted then waits for it, so the line
  // never reaches the terminal the eject is about to kill.
  ejecting: Promise<void> | null;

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

// A turn that runs or waits to run keeps its session's host awake.
export function hasActiveTurn(runtime: SessionRuntime | undefined): boolean {
  return runtime !== undefined && (runtime.headlessRun !== null || runtime.queuedTurns.length > 0);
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

    queuedTurns: [],

    unwrittenEnds: [],

    typedTurn: null,

    headlessStarted: false,

    pendingEject: null,

    ejecting: null,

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

      // A daemon restart leaves the stored handoff turn to the restore, which ends it lost.
      runtime.pendingEject?.cancel();
      runtime.pendingEject = null;
      runtime.bootWaiter?.();
      runtime.bootWaiter = null;
    },

    stopHeadlessRun: (laterTurns) => runtime.headlessRun?.stop(laterTurns) ?? Promise.resolve(),
  };

  return runtime;
}
