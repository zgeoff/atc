import type { ExecutionProvider } from '@atc/plugin-api';
import type { HarnessPlan } from '../auth/types';
import type { DaemonContext } from '../types';

export interface TranscriptWindow {
  readonly size: number;
  readonly bytes: Uint8Array;
}

// A window read on a host in whole blocks, with the count of the bytes those blocks held.
export interface LogWindow extends TranscriptWindow {
  readonly readBytes: number;
}

export type MessageView = NonNullable<Awaited<ReturnType<DaemonContext['readMessage']>>>;

export interface HarnessLaunch {
  readonly provider: ExecutionProvider;
  readonly plan: Omit<HarnessPlan, 'args'> & { readonly args: readonly string[] };
  readonly recordPath: string | null;
  readonly cols: number;
  readonly rows: number;

  readonly isRestore: boolean;
}

// The number of an eject's handoff turn, which the store already holds.
export interface EjectedTurn {
  readonly turn: number;
}

export interface AdoptOptions {
  readonly canProceed?: () => boolean;

  // Whether a restore of the fleet asks for the terminal, and not a client.
  readonly isRestore?: boolean;
}

export type ReportedState = 'idle' | 'working' | 'done' | 'blocked' | 'error';

// One program's latest report about itself. The record with an empty id is the root: the agent
// itself.
export interface StatusRecord {
  readonly state: ReportedState;
  readonly id: string;
  readonly kind: 'permission' | 'question' | 'auth' | null;
  readonly progress: number | null;
  readonly app: string | null;
  readonly title: string | null;
  readonly message: string | null;
}

export type StatusMessage =
  | { readonly kind: 'query' }
  | { readonly kind: 'clear'; readonly id: string }
  | { readonly kind: 'report'; readonly record: StatusRecord };

// What a headless stop does with a turn submitted while the stopped process still runs: 'end' ends
// it as stopped, for a stop that a terminal follows; 'start' starts it once the process exits.
export type LaterTurns = 'end' | 'start';

// The result of an ejected terminal's wait for its exit: true once the process exited.
export type TerminalExitResult =
  | PromiseFulfilledResult<boolean>
  | { readonly status: 'rejected'; readonly reason: unknown };

export type TerminalExitOutcome = 'exited' | 'alive';
