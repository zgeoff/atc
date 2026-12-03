import type { LaunchTicket } from '@atc/plugin-api';
import type { Clock } from '@zgeoff/std';

export interface ImpHarnessHost {
  // True while the provider puts the host to sleep. A connection that drops then was cut by
  // the sleep, so the harness does not end.
  readonly isSuspending: () => boolean;

  readonly onDone: () => void;

  // The wait before each reconnect after a connection ends without an
  // exit; the harness ends once they run out, unless both steady options below are set.
  readonly reconnectDelaysMs: readonly number[];

  // The fixed wait between reconnects once the delays run out, and how long after a streak's
  // first failed reconnect the harness keeps trying. Each counts only with the other set.
  readonly steadyReconnectDelayMs?: number;

  readonly reattachWindowMs?: number;

  readonly clock?: Clock;

  // Settles once the harness may start, such as when its report socket
  // listens; a rejection ends the harness before it starts.
  readonly ready?: Promise<void>;

  readonly admit?: (
    kind: 'start' | 'attach',
    send: (ticket: LaunchTicket) => void,
  ) => Promise<void>;
}
