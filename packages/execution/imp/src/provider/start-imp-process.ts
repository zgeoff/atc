import { createLineFeed } from '@atc/core';
import type { LaunchTicket, ProcessHandle, ProcessSpec } from '@atc/plugin-api';
import { buildSessionEnv } from '@atc/protocol/session';
import { systemClock } from '@zgeoff/std';
import type { Clock } from '@zgeoff/std';
import { buildGuestEnv } from '../guest-atc/build-guest-env';
import { buildHomeRelativeCommand } from '../guest-atc/build-home-relative-command';
import type { ImpHost } from '../port/imp-host';
import type { ImpCommandRun, ImpPort } from '../port/imp-port';

type ImpRunEnd = Awaited<ImpCommandRun['ended']>;

interface ProcessReporter {
  readonly path: string;
  readonly outbox: string;
  readonly listening: Promise<void>;
  readonly stop: () => void;
}

interface ImpProcessOptions {
  readonly dropSysAdmin: boolean;

  // The provider's options: killGraceMs is how long a killed process may ignore SIGTERM before it
  // gets SIGKILL, 10 s by default, and clock times it.
  readonly timing: {
    readonly killGraceMs?: number | undefined;
    readonly clock?: Clock | undefined;
  };
  readonly openReporter: (relay: NonNullable<ProcessSpec['relay']>) => ProcessReporter;
}

// The ends of a connection that may have dropped while the process ran, from impd's own codes.
const LOST_CONNECTION_CODES: ReadonlySet<string> = new Set([
  'CONNECTION_CLOSED',
  'RESTARTING',
  'DETACHED',
  'BAD_MESSAGE',
  'LOCAL_ERROR',
]);

const DEFAULT_KILL_GRACE_MS = 10_000;

// A running turn counts as a harness, so a sleep that checks for idle refuses while it runs. The
// lease stays when it ends, since the headless session that ran it still holds the imp.
export function startImpProcess(
  port: Pick<ImpPort, 'startCommand'>,
  host: ImpHost,
  spec: ProcessSpec,
  options: ImpProcessOptions,
): ProcessHandle {
  const command = buildHomeRelativeCommand([spec.bin, ...spec.args], spec.cwd);
  const feed = createLineFeed();
  const killed = Promise.withResolvers<void>();

  const state: {
    run: ImpCommandRun | null;
    isKilled: boolean;
    reporter: ProcessReporter | null;
    cancelKill: (() => void) | null;
  } = { run: null, isKilled: false, reporter: null, cancelKill: null };

  const startCommand = (gate?: () => boolean): ImpCommandRun => {
    const reporter = state.reporter;

    return port.startCommand(
      host.name,
      {
        argv: command.argv,
        cwd: command.cwd,
        env: {
          ...buildGuestEnv(spec.env),
          ...(reporter === null
            ? {}
            : buildSessionEnv({ socket: reporter.path, bridge: true, outbox: reporter.outbox })),
        },
        stdin: new TextEncoder().encode(spec.stdin),
        ...(spec.requireBroker === true ? { require: ['broker'] } : {}),
        ...(options.dropSysAdmin ? { dropSysAdmin: true } : {}),
      },
      feed.write,
      gate,
    );
  };

  // The ticket is checked at the connection's first send, after impd's client has checked its
  // features, so a revoke or a rebind that comes while the connection opens stops it unsent.
  const startAdmitted = async (admit: NonNullable<ProcessSpec['admit']>): Promise<ImpRunEnd> => {
    const admitted: { ticket: LaunchTicket | null; refusal: unknown } = {
      ticket: null,
      refusal: null,
    };

    const canSend = (ticket: LaunchTicket): boolean => {
      if (state.isKilled) {
        return false;
      }

      admitted.refusal = ticket.check();

      return admitted.refusal === null;
    };

    try {
      await admit('start', (ticket) => {
        admitted.ticket = ticket;

        if (!state.isKilled) {
          state.run = startCommand(() => canSend(ticket));
        }
      });
    } catch (error) {
      admitted.ticket?.release();
      logRefusal(error);

      return { kind: 'exit', code: null };
    }

    const started = state.run;

    if (started === null) {
      admitted.ticket?.release();

      return { kind: 'exit', code: null };
    }

    try {
      const ended = await started.ended;

      if (admitted.refusal !== null) {
        logRefusal(admitted.refusal);

        return { kind: 'exit', code: null };
      }

      return ended;
    } finally {
      admitted.ticket?.release();
    }
  };

  const logRefusal = (error: unknown): void => {
    host.log?.(
      `atc could not admit a headless turn's process on imp ${host.name}: ${formatError(error)}`,
    );
  };

  // The process's hooks reach the daemon only once the guest socket listens, so it starts after.
  // The turn's result comes on stdout, so a socket that cannot listen costs only its hooks.
  const runToEnd = async (): Promise<ImpRunEnd> => {
    const reporter = state.reporter;

    if (reporter !== null) {
      try {
        await Promise.race([reporter.listening, killed.promise]);
      } catch (error) {
        host.log?.(
          `atc could not listen for a headless turn's hooks on imp ${host.name}, so the turn runs without them: ${formatError(error)}`,
        );
      }
    }

    if (state.isKilled) {
      return { kind: 'exit', code: null };
    }

    if (spec.admit === undefined) {
      state.run = startCommand();

      return state.run.ended;
    }

    return startAdmitted(spec.admit);
  };

  const waitForExit = async (): Promise<{ exitCode: number | null; lost?: true }> => {
    host.harnesses += 1;
    state.reporter = spec.relay === undefined ? null : options.openReporter(spec.relay);

    const ended = await runToEnd();

    state.cancelKill?.();
    state.reporter?.stop();
    feed.end();

    host.harnesses -= 1;

    if (ended.kind === 'exit') {
      return { exitCode: ended.code };
    }

    // A start impd refused, such as one whose broker was not ready, and a lost connection both
    // end with no exit code. Only a lost connection can leave the process running.
    host.log?.(
      `atc lost a headless turn's process on imp ${host.name} (${ended.error.code}: ${ended.error.message})`,
    );

    return LOST_CONNECTION_CODES.has(ended.error.code)
      ? { exitCode: null, lost: true }
      : { exitCode: null };
  };

  return {
    onLine: feed.onLine,

    // A process that ignores SIGTERM keeps the host's harness count above 0, so atc would renew
    // the host's lease for ever; SIGKILL after the grace period bounds that.
    kill: () => {
      state.isKilled = true;

      killed.resolve();
      state.run?.kill();

      if (state.cancelKill === null && state.run !== null) {
        state.cancelKill = (options.timing.clock ?? systemClock).schedule(() => {
          state.run?.kill('SIGKILL');
        }, options.timing.killGraceMs ?? DEFAULT_KILL_GRACE_MS);
      }
    },
    exited: waitForExit(),
  };
}

function formatError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
