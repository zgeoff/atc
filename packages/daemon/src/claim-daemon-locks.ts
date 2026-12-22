import { buildDaemonStatePaths } from '@atc/config';
import { claimDaemonLock, readDaemonRecord } from '@atc/lifecycle';
import type { DaemonLock } from '@atc/lifecycle';
import type { Clock } from '@zgeoff/std';
import { probeHeldSocket } from './transport/probe-held-socket';
import type { DaemonOptions } from './types';

// The state folder follows the home folder and the sockets follow the runtime folder, so a daemon
// with another home can hold the sockets. Each server removes the file at its path before it
// binds, so a start claims both folders before any of them.
export async function claimDaemonLocks(
  opts: Pick<DaemonOptions, 'stateDir' | 'socketPath' | 'reporterSocketPath' | 'eventsSocketPath'>,
  clock: Pick<Clock, 'now' | 'schedule'>,
): Promise<DaemonLock> {
  const stateLock = await claimStateLock(opts.stateDir, clock);

  try {
    const socketLock = await claimSocketLock(
      [
        opts.socketPath,
        opts.reporterSocketPath,
        ...(opts.eventsSocketPath === undefined ? [] : [opts.eventsSocketPath]),
      ],
      clock,
    );

    return {
      dispose: () => {
        socketLock.dispose();
        stateLock.dispose();
      },
    };
  } catch (error) {
    stateLock.dispose();
    throw error;
  }
}

const LOCK_WAIT_MS = 2000;

async function claimStateLock(
  stateDir: string,
  clock: Pick<Clock, 'now' | 'schedule'>,
): Promise<DaemonLock> {
  const paths = buildDaemonStatePaths(stateDir);

  const lock = await claimDaemonLock(paths.lockFile, LOCK_WAIT_MS, clock);

  if (lock === null) {
    const holder = readDaemonRecord(paths.recordFile);
    const where = holder === null ? '' : ` (pid ${holder.pid}, socket ${holder.socketPath})`;

    throw buildLockedError(`another daemon already serves ${stateDir}${where}`);
  }

  return lock;
}

function buildLockedError(message: string): Error {
  return Object.assign(new Error(`atc daemon: ${message}`), { code: 'daemon_locked' });
}

async function claimSocketLock(
  paths: readonly [string, ...string[]],
  clock: Pick<Clock, 'now' | 'schedule'>,
): Promise<DaemonLock> {
  const lock = await claimDaemonLock(`${paths[0]}.lock`, LOCK_WAIT_MS, clock);

  if (lock === null) {
    throw buildHeldSocketError(paths[0]);
  }

  // A daemon from before the socket lock holds its sockets with no lock.
  for (const path of paths) {
    const held = await probeHeldSocket(path);

    if (held) {
      lock.dispose();
      throw buildHeldSocketError(path);
    }
  }

  return lock;
}

function buildHeldSocketError(path: string): Error {
  return buildLockedError(
    `another daemon already serves the socket ${path}; stop that daemon, or start this one with XDG_RUNTIME_DIR set to a folder of its own`,
  );
}
