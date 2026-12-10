import { createLineFeed } from '@atc/core';
import type { LaunchTicket, ProcessHandle, ProcessSpec } from '@atc/plugin-api';
import { buildGuestEnv } from '../guest-atc/build-guest-env';
import { buildHomeRelativeCommand } from '../guest-atc/build-home-relative-command';
import type { ImpHost } from '../port/imp-host';
import type { ImpCommandRun, ImpPort } from '../port/imp-port';

type ImpRunEnd = Awaited<ImpCommandRun['ended']>;

// A running turn counts as a harness, so a sleep that checks for idle refuses while it runs. The
// lease stays when it ends, since the headless session that ran it still holds the imp.
export function startImpProcess(
  port: Pick<ImpPort, 'startCommand'>,
  host: ImpHost,
  spec: ProcessSpec,
  dropSysAdmin: boolean,
): ProcessHandle {
  const command = buildHomeRelativeCommand([spec.bin, ...spec.args], spec.cwd);
  const feed = createLineFeed();
  const state: { run: ImpCommandRun | null; isKilled: boolean } = { run: null, isKilled: false };

  const startCommand = (): ImpCommandRun =>
    port.startCommand(
      host.name,
      {
        argv: command.argv,
        cwd: command.cwd,
        env: buildGuestEnv(spec.env),
        stdin: new TextEncoder().encode(spec.stdin),
        ...(spec.requireBroker === true ? { require: ['broker'] } : {}),
        ...(dropSysAdmin ? { dropSysAdmin: true } : {}),
      },
      feed.write,
    );

  // The ticket is checked just before the command goes out, so a revoke or a rebind that came
  // first stops it unsent.
  const startAdmitted = async (admit: NonNullable<ProcessSpec['admit']>): Promise<ImpRunEnd> => {
    const admitted: { ticket: LaunchTicket | null } = { ticket: null };

    try {
      await admit('start', (ticket) => {
        admitted.ticket = ticket;

        if (state.isKilled) {
          return;
        }

        const refusal = ticket.check();

        if (refusal !== null) {
          throw refusal;
        }

        state.run = startCommand();
      });
    } catch (error) {
      admitted.ticket?.release();

      host.log?.(
        `atc could not admit a headless turn's process on imp ${host.name}: ${error instanceof Error ? error.message : String(error)}`,
      );

      return { kind: 'exit', code: null };
    }

    const started = state.run;

    if (started === null) {
      admitted.ticket?.release();

      return { kind: 'exit', code: null };
    }

    try {
      return await started.ended;
    } finally {
      admitted.ticket?.release();
    }
  };

  const waitForExit = async (): Promise<{ exitCode: number | null }> => {
    host.harnesses += 1;

    let ended: ImpRunEnd;

    if (spec.admit === undefined) {
      state.run = startCommand();

      ended = await state.run.ended;
    } else {
      ended = await startAdmitted(spec.admit);
    }

    feed.end();

    host.harnesses -= 1;

    if (ended.kind === 'exit') {
      return { exitCode: ended.code };
    }

    // A start impd refused, such as one whose broker was not ready, and a lost connection both
    // end with no exit code; only the log says which.
    host.log?.(
      `atc lost a headless turn's process on imp ${host.name} (${ended.error.code}: ${ended.error.message})`,
    );

    return { exitCode: null };
  };

  return {
    onLine: feed.onLine,
    kill: () => {
      state.isKilled = true;
      state.run?.kill();
    },
    exited: waitForExit(),
  };
}
