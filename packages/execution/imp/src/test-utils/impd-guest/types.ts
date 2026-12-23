import type { Socket } from 'node:net';
import type { ServerWebSocket } from 'bun';

// impd's refusal of an exec or a tunnel, as its error message carries it.
export interface GuestRefusal {
  readonly code: string | null;
  readonly message: string;
  readonly data?: unknown;
}

// What the guest holds for one imp. A destroy of the imp, or the guest's stop, closes each socket
// in stops and kills each process group in groups.
export interface GuestImp {
  readonly id: string;
  readonly name: string;

  // Each ref a destroy may name the imp by: its ID, its name, and project/name in a project.
  readonly refs: readonly string[];
  readonly home: string;
  readonly stops: Set<() => void>;
  readonly groups: Set<number>;
}

export type GuestAdmission =
  | { readonly kind: 'admitted'; readonly imp: GuestImp }
  | { readonly kind: 'refused'; readonly refusal: GuestRefusal };

export interface GuestAdmitOptions {
  readonly wake: boolean;
}

export interface GuestContext {
  readonly guestRoot: string;

  // The env every guest process gets before its message's env.
  readonly baseEnv: Readonly<Record<string, string>>;

  // The env every guest process gets after its message's env, so the run's sweep finds it.
  readonly runEnv: Readonly<Record<string, string>>;

  // Asks upstream whether the socket's token may exec in the imp, and wakes a sleeping imp when
  // asked to.
  readonly admit: (
    ref: string,
    token: string | null,
    options: GuestAdmitOptions,
  ) => Promise<GuestAdmission>;

  // False once impd destroyed the imp or the guest stopped, so work that waited on either ends.
  readonly isHeld: (imp: GuestImp) => boolean;

  readonly listeners: Map<string, GuestListener>;
}

// A connection to a guest listener, held paused until the client accepts it.
export interface GuestListener {
  readonly imp: GuestImp;
  readonly take: (connection: number) => Socket | undefined;
}

export interface GuestSocketData {
  readonly route: 'exec' | 'tunnel';
  readonly token: string | null;
  handler: GuestSocketHandler | null;
}

export interface GuestSocketHandler {
  readonly onMessage: (message: string | Uint8Array) => void;
  readonly onDrain: () => void;
  readonly onClose: () => void;
}

export type GuestSocket = ServerWebSocket<GuestSocketData>;
