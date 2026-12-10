import { readCleanEnv } from '@atc/config';
import type { ProcessHandle, ProcessSpec } from '@atc/plugin-api';
import { findProgramPath } from './find-program-path';

export function startLocalProcess(spec: ProcessSpec): ProcessHandle {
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

  const reading = readLines(subprocess.stdout, sendLine);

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
    exited: waitForExit(subprocess, reading),
  };
}

async function readLines(
  stream: ReadableStream<Uint8Array>,
  sendLine: (line: string) => void,
): Promise<void> {
  const decoder = new TextDecoder();

  let partial = '';

  try {
    for await (const chunk of stream) {
      const lines = `${partial}${decoder.decode(chunk, { stream: true })}`.split('\n');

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

async function waitForExit(
  subprocess: Pick<Bun.Subprocess, 'exited' | 'exitCode'>,
  reading: Promise<void>,
): Promise<{ exitCode: number | null }> {
  await Promise.all([subprocess.exited, reading]);

  return { exitCode: subprocess.exitCode };
}
