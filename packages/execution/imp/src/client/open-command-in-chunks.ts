import { openExecSession } from '@impz/client';
import type { ExecOutcome, ExecSession, ExecSessionOptions } from '@impz/client';
import { ignoreRejection } from '@zgeoff/std';
import type { ImpCommand, ImpStartedCommand } from '../port/imp-port';

interface CommandOpening {
  readonly url: string;
  readonly token: string | null;
  readonly name: string;
  readonly command: ImpCommand & Partial<ImpStartedCommand>;
  readonly onOutput: ExecSessionOptions['onOutput'];
  readonly connect: ExecSessionOptions['connect'];
}

// impd takes no WebSocket message over its size limit and closes the exec
// when one arrives, so a command's input goes over in pieces well below it.
const STDIN_CHUNK_BYTES = 1024 * 1024;

// Opens a command with no terminal, then writes its input in chunks once it starts and closes it.
export function openCommandInChunks(opening: CommandOpening): {
  readonly session: Pick<ExecSession, 'isStarted' | 'sendSignal'>;
  readonly outcome: Promise<ExecOutcome>;

  // Closes the socket. impd's client settles no outcome for a socket it closed itself, so a stop
  // settles it here.
  readonly stop: () => void;
} {
  const command = opening.command;
  const started = Promise.withResolvers<void>();

  const session = openExecSession({
    baseUrl: opening.url,
    token: opening.token,
    start: {
      name: opening.name,
      argv: command.argv,
      tty: false,
      ...(command.cwd === undefined ? {} : { cwd: command.cwd }),
      ...(command.env === undefined ? {} : { env: command.env }),
      ...(command.require === undefined ? {} : { require: command.require }),
      ...(command.dropSysAdmin === true ? { dropSysAdmin: true } : {}),
    },
    onStarted: () => {
      started.resolve();
    },
    onOutput: opening.onOutput,
    connect: opening.connect,
  });

  const state = { ended: false };
  const stopped = Promise.withResolvers<ExecOutcome>();

  const outcome = (async () => {
    const ended = await Promise.race([session.outcome, stopped.promise]);

    state.ended = true;

    return ended;
  })();

  const writeStdin = async (): Promise<void> => {
    await Promise.race([started.promise, outcome]);

    const stdin = command.stdin ?? new Uint8Array(0);

    try {
      for (let at = 0; at < stdin.byteLength && !state.ended; at += STDIN_CHUNK_BYTES) {
        if (!session.sendStdin(stdin.subarray(at, at + STDIN_CHUNK_BYTES))) {
          await session.waitForDrain();
        }
      }

      session.closeStdin();
    } catch {
      // A socket that closes during the write ends the command, and its outcome says how.
    }
  };

  ignoreRejection(
    writeStdin(),
    'a socket that closes during the write ends the command, and its outcome says how',
  );

  return {
    session,
    outcome,
    stop: () => {
      session.stop();
      stopped.resolve({ kind: 'closed', reason: 'atc closed the command' });
    },
  };
}
