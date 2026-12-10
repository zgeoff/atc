import { readCleanEnv } from '@atc/config';
import type { ProcessHandle, ProcessSpec } from '@atc/plugin-api';
import type { Clock } from '@zgeoff/std';
import { findProgramPath } from './find-program-path';

export function startLocalProcess(
  spec: ProcessSpec,
  clock: Pick<Clock, 'schedule'>,
): ProcessHandle {
  const env = readCleanEnv(spec.env, spec.withheldEnv);
  const bin = findProgramPath(spec.bin, env, spec.cwd);

  if (bin === null) {
    throw new Error(`process start failed: ${spec.bin} is not a program the turn can start`);
  }

  const subprocess = Bun.spawn([bin, ...spec.args], {
    cwd: spec.cwd,
    env,
    stdin: new TextEncoder().encode(spec.stdin),
    stdout: 'pipe',
    stderr: 'ignore',
  });

  const listeners: ((line: string) => void)[] = [];

  // A line read before any listener is kept for the first one.
  const held: string[] = [];

  const sendLine = (line: string): void => {
    if (listeners.length === 0) {
      held.push(line);

      return;
    }

    for (const listener of listeners) {
      listener(line);
    }
  };

  const output = subprocess.stdout.getReader();
  const reading = readLines(output, sendLine);

  return {
    onLine: (listener) => {
      listeners.push(listener);

      for (const line of held.splice(0)) {
        listener(line);
      }
    },
    kill: () => {
      subprocess.kill();
    },
    exited: waitForExit(subprocess, output, reading, clock),
  };
}

interface OutputReader {
  readonly read: () => Promise<{ done: boolean; value?: Uint8Array | undefined }>;
  readonly cancel: () => Promise<void>;
}

async function readLines(output: OutputReader, sendLine: (line: string) => void): Promise<void> {
  const decoder = new TextDecoder();

  let partial = '';

  try {
    for (let chunk = await output.read(); !chunk.done; chunk = await output.read()) {
      const lines = `${partial}${decoder.decode(chunk.value, { stream: true })}`.split('\n');

      partial = lines.pop() ?? '';

      for (const line of lines) {
        sendLine(line);
      }
    }
  } catch {
    // A stream that breaks ends the lines; the exit still settles the turn.
  }

  const last = `${partial}${decoder.decode()}`;

  if (last !== '') {
    sendLine(last);
  }
}

// A child the process left running, such as a background helper, can hold its output open after
// it exits; the lines it wrote before the exit are read well inside this time.
const DRAIN_AFTER_EXIT_MS = 1000;

async function waitForExit(
  subprocess: Pick<Bun.Subprocess, 'exited' | 'exitCode'>,
  output: OutputReader,
  reading: Promise<void>,
  clock: Pick<Clock, 'schedule'>,
): Promise<{ exitCode: number | null }> {
  await subprocess.exited;

  const cancelDrain = clock.schedule(() => {
    void output.cancel();
  }, DRAIN_AFTER_EXIT_MS);

  await reading;

  cancelDrain();

  return { exitCode: subprocess.exitCode };
}
