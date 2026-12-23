import { mkdirSync } from 'node:fs';
import { constants } from 'node:os';
import { ignoreRejection, isOneOf } from '@zgeoff/std';
import type { FileSink, Subprocess } from 'bun';
import { match } from 'ts-pattern';
import { z } from 'zod';
import { probeGroupAlive } from './probe-group-alive';
import type {
  GuestContext,
  GuestImp,
  GuestRefusal,
  GuestSocket,
  GuestSocketHandler,
} from './types';

// impd's exec frame: one channel byte, then the bytes.
const STDIN_CHANNEL = 0;
const STDOUT_CHANNEL = 1;
const STDERR_CHANNEL = 2;

// impd's limits: a frame of output holds at most this many bytes, and output waits while the
// socket holds more than the high water unsent.
const MAX_FRAME_BYTES = 65_536;
const HIGH_WATER_BYTES = 1_048_576;
const DRAIN_POLL_MS = 50;

const TERMINAL_REFUSAL =
  'the stand-in guest runs no terminal session; it runs a command only with tty false';

const ARGV_SCHEMA = z.array(z.string()).min(1);
const ENV_SCHEMA = z.record(z.string(), z.string());

const START_SCHEMA = z.object({
  type: z.literal('start'),
  name: z.string(),
  argv: ARGV_SCHEMA,
  env: ENV_SCHEMA.optional(),
  cwd: z.string().optional(),
  tty: z.boolean(),
});

const SIGNAL_SCHEMA = z.object({ type: z.literal('signal'), signal: z.string() });

const EXEC_MESSAGE_SCHEMA = z.discriminatedUnion('type', [
  START_SCHEMA,
  z.object({ type: z.literal('attach'), name: z.string() }),
  z.object({ type: z.literal('stdin_eof') }),
  SIGNAL_SCHEMA,
  z.object({ type: z.literal('resize') }),
  z.object({ type: z.literal('stdout_ack') }),
]);

type ExecMessage = z.infer<typeof EXEC_MESSAGE_SCHEMA>;

type ExecStart = Extract<ExecMessage, { type: 'start' }>;

const SIGNAL_NAMES = Object.keys(constants.signals).filter((name): name is NodeJS.Signals =>
  name.startsWith('SIG'),
);

// Answers one exec socket as impd's agent would for a command with no terminal: the command runs
// as a local process in a process group of its own, in the imp's HOME unless its message names a
// folder.
export function createGuestExec(socket: GuestSocket, context: GuestContext): GuestSocketHandler {
  const state: {
    phase: 'waiting' | 'starting' | 'running' | 'closed';
    process: Subprocess<'pipe', 'pipe', 'pipe'> | null;
    exited: boolean;
    stdin: Promise<void>;
  } = { phase: 'waiting', process: null, exited: false, stdin: Promise.resolve() };

  const pending: (string | Uint8Array)[] = [];
  const drainWaiters: (() => void)[] = [];

  const sendText = (message: Record<string, unknown>): void => {
    if (state.phase !== 'closed') {
      socket.send(JSON.stringify(message));
    }
  };

  const close = (code: number, reason: string): void => {
    if (state.phase === 'closed') {
      return;
    }

    state.phase = 'closed';

    socket.close(code, reason);
  };

  const refuse = (refusal: GuestRefusal): void => {
    sendText({
      type: 'error',
      message: refusal.message,
      ...(refusal.code === null ? {} : { code: refusal.code }),
      ...(refusal.data === undefined ? {} : { data: refusal.data }),
    });

    close(1011, 'exec failed');
  };

  const waitForDrain = async (): Promise<void> => {
    while (state.phase !== 'closed' && socket.getBufferedAmount() > HIGH_WATER_BYTES) {
      const drained = Promise.withResolvers<void>();
      const timer = setTimeout(drained.resolve, DRAIN_POLL_MS);

      drainWaiters.push(drained.resolve);

      await drained.promise;

      clearTimeout(timer);
    }
  };

  const sendOutput = async (channel: number, stream: ReadableStream<Uint8Array>): Promise<void> => {
    for await (const chunk of stream) {
      for (let at = 0; at < chunk.byteLength; at += MAX_FRAME_BYTES) {
        if (state.phase === 'closed') {
          return;
        }

        const data = chunk.subarray(at, at + MAX_FRAME_BYTES);

        const frame = new Uint8Array(data.byteLength + 1);

        frame[0] = channel;

        frame.set(data, 1);
        socket.send(frame);

        await waitForDrain();
      }
    }
  };

  const signalGroup = (signal: NodeJS.Signals): void => {
    const process = state.process;

    if (process === null || state.exited) {
      return;
    }

    try {
      globalThis.process.kill(-process.pid, signal);
    } catch {
      // The group has no process left to signal.
    }
  };

  const writeStdin = (stdin: FileSink, data: Uint8Array): void => {
    state.stdin = (async () => {
      await state.stdin;

      try {
        await stdin.write(data);
        await stdin.flush();
      } catch {
        // A process that closed its stdin takes no more input, as a pipe in the guest would.
      }
    })();
  };

  const endStdin = (stdin: FileSink): void => {
    state.stdin = (async () => {
      await state.stdin;

      try {
        await stdin.end();
      } catch {
        // A process that closed its stdin already has its end.
      }
    })();
  };

  const applyMessage = (message: string | Uint8Array): void => {
    const process = state.process;

    if (process === null) {
      return;
    }

    if (typeof message !== 'string') {
      if (message[0] === STDIN_CHANNEL) {
        writeStdin(process.stdin, message.subarray(1));
      }

      return;
    }

    const parsed = parseExecMessage(message);

    if (parsed === null) {
      return;
    }

    match(parsed)
      .with({ type: 'stdin_eof' }, () => {
        endStdin(process.stdin);
      })
      .with({ type: 'signal' }, (signal) => {
        if (isOneOf(signal.signal, SIGNAL_NAMES)) {
          signalGroup(signal.signal);
        }
      })
      .with(
        { type: 'start' },
        { type: 'attach' },
        { type: 'resize' },
        { type: 'stdout_ack' },
        () => {},
      )
      .exhaustive();
  };

  const runCommand = async (start: ExecStart): Promise<void> => {
    const admission = await context.admit(start.name, socket.data.token, { wake: true });

    if (state.phase === 'closed') {
      return;
    }

    if (admission.kind === 'refused') {
      refuse(admission.refusal);

      return;
    }

    const imp = admission.imp;

    if (!context.isHeld(imp)) {
      refuse({ code: 'NOT_FOUND', message: `imp ${start.name} is gone` });

      return;
    }

    mkdirSync(imp.home, { recursive: true, mode: 0o700 });

    const spawned = trySpawn(start, imp, context);

    if (spawned instanceof Error) {
      refuse({
        code: null,
        message: `the guest could not start ${start.argv[0]}: ${spawned.message}`,
      });

      return;
    }

    state.process = spawned;
    state.phase = 'running';

    const stopSocket = () => {
      close(1011, 'the imp is gone');
    };

    imp.groups.add(spawned.pid);
    imp.stops.add(stopSocket);

    sendText({ type: 'started', pid: spawned.pid });

    for (const message of pending.splice(0)) {
      applyMessage(message);
    }

    await Promise.all([
      sendOutput(STDOUT_CHANNEL, spawned.stdout),
      sendOutput(STDERR_CHANNEL, spawned.stderr),
    ]);

    await spawned.exited;

    state.exited = true;

    imp.stops.delete(stopSocket);

    // A child the command left running keeps its group, which a destroy or a stop still ends.
    if (!probeGroupAlive(spawned.pid)) {
      imp.groups.delete(spawned.pid);
    }

    sendText({ type: 'exit', code: spawned.exitCode, signal: spawned.signalCode });
    close(1000, 'exited');
  };

  const tryRunCommand = async (start: ExecStart): Promise<void> => {
    try {
      await runCommand(start);
    } catch (error) {
      refuse({ code: null, message: error instanceof Error ? error.message : String(error) });
    }
  };

  const startCommand = (message: ExecMessage): void => {
    match(message)
      .with({ type: 'start', tty: false }, (start) => {
        state.phase = 'starting';

        ignoreRejection(
          tryRunCommand(start),
          'a failed command answers its socket with the failure',
        );
      })
      .with({ type: 'start' }, { type: 'attach' }, () => {
        refuse({ code: 'PRECONDITION_FAILED', message: TERMINAL_REFUSAL });
      })
      .with(
        { type: 'stdin_eof' },
        { type: 'signal' },
        { type: 'resize' },
        { type: 'stdout_ack' },
        () => {
          close(1002, 'the first message must be a start');
        },
      )
      .exhaustive();
  };

  return {
    onMessage: (message) => {
      match(state.phase)
        .with('waiting', () => {
          const parsed = typeof message === 'string' ? parseExecMessage(message) : null;

          if (parsed === null) {
            close(1002, 'bad message');
          } else {
            startCommand(parsed);
          }
        })
        .with('starting', () => {
          pending.push(message);
        })
        .with('running', () => {
          applyMessage(message);
        })
        .with('closed', () => {})
        .exhaustive();
    },

    onDrain: () => {
      for (const wake of drainWaiters.splice(0)) {
        wake();
      }
    },

    // impd ends a command whose socket closes before it exits.
    onClose: () => {
      const wasOpen = state.phase !== 'closed';

      state.phase = 'closed';

      if (wasOpen) {
        signalGroup('SIGTERM');
      }

      for (const wake of drainWaiters.splice(0)) {
        wake();
      }
    },
  };
}

function parseExecMessage(text: string): ExecMessage | null {
  try {
    const parsed = EXEC_MESSAGE_SCHEMA.safeParse(JSON.parse(text));

    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

// A command gets only the guest's env, never the launcher's: the guest PATH unless its message
// sets one, its message's env, then the run's test home and the imp's HOME.
function trySpawn(
  start: ExecStart,
  imp: GuestImp,
  context: GuestContext,
): Subprocess<'pipe', 'pipe', 'pipe'> | Error {
  try {
    return Bun.spawn([...start.argv], {
      cwd: start.cwd ?? imp.home,
      env: { ...context.baseEnv, ...start.env, ...context.runEnv, HOME: imp.home },
      stdin: 'pipe',
      stdout: 'pipe',
      stderr: 'pipe',
      detached: true,
    });
  } catch (error) {
    return error instanceof Error ? error : new Error(String(error));
  }
}
