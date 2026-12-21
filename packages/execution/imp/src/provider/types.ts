import type { Clock } from '@zgeoff/std';

export interface ImpTargetOptions {
  readonly impPrefix?: string;
  readonly rebindChangedAuth?: boolean;
  readonly dropSysAdmin?: boolean;
  readonly image?: string;
  readonly memoryMib?: number;
  readonly maxMemoryMib?: number;
  readonly guestDir?: string;
  readonly guestATC?: string;
  readonly sessionEnv?: Readonly<Record<string, string>>;

  readonly cloneMirror?: { readonly socket: string };
}

export interface ImpProviderOptions {
  readonly leaseSeconds?: number;

  // How long a headless turn's process may ignore SIGTERM before it gets SIGKILL. Defaults to
  // 10 s.
  readonly killGraceMs?: number;

  // Applies only when a harness connection ends without an exit; each entry is the wait before
  // the next reconnect.
  readonly reconnectDelaysMs?: readonly number[];

  // The fixed wait between reconnects once `reconnectDelaysMs` runs out, while impd stays
  // unreachable. Defaults to 30 s.
  readonly steadyReconnectDelayMs?: number;

  // How long after its first failed reconnect a harness keeps trying before it ends.
  // Defaults to 10 minutes.
  readonly reattachWindowMs?: number;

  // Times each harness's reconnects. Defaults to the system clock.
  readonly clock?: Clock;

  // The Linux atc binary on the daemon's machine that the provider copies
  // into an imp without one, or null for none. A compiled daemon on Linux
  // copies itself; one run from source has no binary to copy.
  readonly atcBinary?: string | null;

  // The atc version the daemon runs, which the image's atc must print for
  // hooks to run it.
  readonly version: string;
}
