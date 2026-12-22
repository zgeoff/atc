import { readCleanEnv } from '@atc/config';
import { createLineFeed } from '@atc/core';
import type { LineFeed } from '@atc/core';
import type { ProcessHandle, ProcessSpec } from '@atc/plugin-api';
import type { Clock } from '@zgeoff/std';
import { ignoreRejection } from '@zgeoff/std';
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

  const feed = createLineFeed();
  const output = subprocess.stdout.getReader();
  const reading = readLines(output, feed);

  return {
    onLine: feed.onLine,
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

async function readLines(output: OutputReader, feed: LineFeed): Promise<void> {
  try {
    for (let chunk = await output.read(); !chunk.done; chunk = await output.read()) {
      if (chunk.value !== undefined) {
        feed.write(chunk.value);
      }
    }
  } catch {
    // A stream that breaks ends the lines; the exit still settles the turn.
  }

  feed.end();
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
    ignoreRejection(
      output.cancel(),
      'a stream that has already failed ends the read that this cancel is for',
    );
  }, DRAIN_AFTER_EXIT_MS);

  await reading;

  cancelDrain();

  return { exitCode: subprocess.exitCode };
}
