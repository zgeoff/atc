import type { DaemonConnection } from '@atcx/client/connection';
import { AtcError } from '@atcx/contract/light';
import type { Clock } from '@zgeoff/std';
import { ignoreRejection, systemClock } from '@zgeoff/std';
import { createActor } from 'xstate';
import { TRANSPORT_MACHINE } from './transport-machine';
import type { TransportReconnect } from './transport-machine';

export type TransportState = 'idle' | 'connecting' | 'ready' | 'backoff' | 'closed';

interface DaemonTransportOptions<C> {
  readonly open: (opened: number) => Promise<C>;
  readonly getConnection: (connection: C) => DaemonConnection;
  readonly reconnect: TransportReconnect;

  readonly backoffMs?: readonly number[];

  readonly isFatal?: (error: unknown) => boolean;

  readonly onReady?: (connection: C) => void;

  readonly onLost?: (connection: C) => void;

  readonly onOpenFailed?: (error: unknown, fatal: boolean) => void;

  readonly clock?: Pick<Clock, 'now' | 'schedule'>;
}

export interface DaemonTransport<C> {
  readonly waitForConnection: () => Promise<C>;
  readonly readState: () => TransportState;
  readonly findLatest: () => C | null;

  readonly isLost: (connection: C) => boolean;
  readonly stopConnection: (connection: C) => void;
  readonly stop: () => void;
}

export function createDaemonTransport<C>(opts: DaemonTransportOptions<C>): DaemonTransport<C> {
  const actor = createActor(TRANSPORT_MACHINE, { input: { reconnect: opts.reconnect } }).start();

  const lost = new WeakSet<DaemonConnection>();

  let current: C | null = null;
  let latest: C | null = null;
  let opened = 0;
  let waiters: PromiseWithResolvers<C>[] = [];
  let cancelBackoff: (() => void) | null = null;
  const readState = (): TransportState => actor.getSnapshot().value;

  const drainWaiters = (error: unknown) => {
    const drained = waiters;

    waiters = [];

    for (const waiter of drained) {
      waiter.reject(error);
    }
  };

  const scheduleRetry = () => {
    const delays = opts.backoffMs ?? [0];
    const failures = actor.getSnapshot().context.failures;
    const delayMs = delays[Math.min(failures, delays.length - 1)] ?? 0;

    cancelBackoff = (opts.clock ?? systemClock).schedule(() => {
      cancelBackoff = null;

      if (readState() !== 'backoff') {
        return;
      }

      actor.send({ type: 'RETRY' });

      ignoreRejection(openConnection(), 'a failed open is retried, or rejects each waiter');
    }, delayMs);
  };

  const recordLoss = (connection: C) => {
    lost.add(opts.getConnection(connection));

    if (current !== connection) {
      return;
    }

    current = null;

    actor.send({ type: 'LOST' });
    opts.onLost?.(connection);

    if (readState() === 'backoff') {
      scheduleRetry();
    }
  };

  const recordOpenFailure = (error: unknown) => {
    if (readState() !== 'connecting') {
      return;
    }

    const fatal = opts.isFatal?.(error) ?? false;

    actor.send({ type: 'OPEN_FAILED', fatal });
    opts.onOpenFailed?.(error, fatal);

    if (readState() === 'backoff') {
      scheduleRetry();

      return;
    }

    drainWaiters(error);
  };

  const openConnection = async () => {
    let connection: C;

    try {
      connection = await opts.open(opened);
    } catch (error) {
      recordOpenFailure(error);

      return;
    }

    if (readState() !== 'connecting') {
      await opts.getConnection(connection).close();

      return;
    }

    opened += 1;
    current = connection;
    latest = connection;

    // closed settles when the socket ends, so a connection that ended already records its loss too.
    ignoreRejection(
      watchClosed(opts.getConnection(connection), () => {
        recordLoss(connection);
      }),
      'the connection settles `closed` when its socket ends and never rejects it',
    );

    actor.send({ type: 'OPENED' });
    opts.onReady?.(connection);
    const resolved = waiters;

    waiters = [];

    for (const waiter of resolved) {
      waiter.resolve(connection);
    }
  };

  const startOpen = () => {
    actor.send({ type: 'CONNECT' });

    ignoreRejection(openConnection(), 'a failed open is retried, or rejects each waiter');
  };

  return {
    waitForConnection: () => {
      const state = readState();

      if (state === 'ready' && current !== null) {
        return Promise.resolve(current);
      }

      if (state === 'closed') {
        return Promise.reject(new AtcError('internal', 'the daemon transport is stopped'));
      }

      const waiter = Promise.withResolvers<C>();

      waiters.push(waiter);

      if (state === 'idle') {
        startOpen();
      }

      return waiter.promise;
    },

    readState,
    findLatest: () => latest,
    isLost: (connection) => lost.has(opts.getConnection(connection)),

    stopConnection: (connection) => {
      recordLoss(connection);

      ignoreRejection(
        opts.getConnection(connection).close(),
        'close() never rejects: it ends the socket and waits for its close event',
      );
    },

    stop: () => {
      const stopped = current;

      cancelBackoff?.();
      cancelBackoff = null;
      current = null;

      actor.send({ type: 'STOP' });

      if (stopped !== null) {
        lost.add(opts.getConnection(stopped));

        ignoreRejection(
          opts.getConnection(stopped).close(),
          'close() never rejects: it ends the socket and waits for its close event',
        );
      }

      drainWaiters(new AtcError('internal', 'the daemon transport is stopped'));
    },
  };
}

async function watchClosed(connection: DaemonConnection, onClosed: () => void): Promise<void> {
  await connection.closed;

  onClosed();
}
