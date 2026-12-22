const POLL_MS = 1;

// Holds the event loop until the process is gone, so nothing in this process sees the exit first.
export function probeProcessEnd(pid: number, timeoutMs: number): boolean {
  const deadline = performance.now() + timeoutMs;

  while (performance.now() < deadline) {
    try {
      process.kill(pid, 0);
    } catch {
      return true;
    }

    Bun.sleepSync(POLL_MS);
  }

  return false;
}
