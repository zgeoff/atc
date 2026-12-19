import { readFileSync } from 'node:fs';

const EXIT_DEADLINE_MS = 2000;

// Blocks the thread until the process has exited, so a test can let a child finish before the
// event loop runs again. It reads the process state from /proc, which only Linux has.
export function waitForExitSync(pid: number): void {
  if (process.platform !== 'linux') {
    throw new Error(`waiting for an exit reads /proc, which ${process.platform} lacks`);
  }

  const deadlineAtMs = Date.now() + EXIT_DEADLINE_MS;

  while (Date.now() < deadlineAtMs) {
    if (!isRunningStat(readStat(pid))) {
      return;
    }
  }

  throw new Error(`process ${pid} still ran after ${EXIT_DEADLINE_MS} ms`);
}

// The state follows the last ")", since the parenthesised name can hold one. A process that exited
// but is not yet reaped is in state Z.
function isRunningStat(stat: string | null): boolean {
  return (
    stat !== null &&
    !stat
      .slice(stat.lastIndexOf(')') + 1)
      .trimStart()
      .startsWith('Z')
  );
}

function readStat(pid: number): string | null {
  try {
    return readFileSync(`/proc/${pid}/stat`, 'utf8');
  } catch {
    return null;
  }
}
