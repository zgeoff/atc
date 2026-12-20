import type { HostState } from '@atc/plugin-api';
import type { Clock } from '@zgeoff/std';
import { collectHostStateReads } from './collect-host-state-reads';
import type { HostStateRead } from './collect-host-state-reads';
import { collectHostStateUpdates } from './collect-host-state-updates';
import type { SessionManager } from './create-session-manager';

export type HostStateManager = Pick<
  SessionManager,
  'sessions' | 'findProvider' | 'findExecutionRefusal' | 'updateHeadlessLifecycle' | 'log'
>;

export interface HostStateReadOptions {
  readonly clock: Pick<Clock, 'schedule'>;

  // A read that outlives the daemon publishes nothing.
  readonly isStopped: () => boolean;

  // The hosts whose last read failed, so each run of failures logs once.
  readonly failingHosts: Set<string>;

  readonly readTimeoutMs?: number;
}

// A headless session's host can sleep between turns with no process of atc's on it to see that,
// so the daemon asks each such host's provider, which answers without waking the host. Returns
// whether any host holds a headless session to follow.
export async function runHostStateReads(
  manager: HostStateManager,
  options: HostStateReadOptions,
): Promise<boolean> {
  const plan = collectHostStateReads(
    manager.sessions,
    (session) =>
      manager.findProvider(session)?.readHostState !== undefined &&
      manager.findExecutionRefusal(session, 'headless') === null,
  );

  for (const id of plan.awake) {
    manager.updateHeadlessLifecycle(id, { vm: 'awake' });
  }

  await Promise.all(plan.reads.map((read) => runHostStateRead(manager, read, options)));

  return plan.isWatching;
}

const READ_TIMEOUT_MS = 10 * 1000;

async function runHostStateRead(
  manager: HostStateManager,
  read: HostStateRead,
  options: HostStateReadOptions,
): Promise<void> {
  const lookupSession = manager.sessions.find((session) => session.id === read.sessions[0]?.id);

  const readHostState =
    lookupSession === undefined ? undefined : manager.findProvider(lookupSession)?.readHostState;

  if (readHostState === undefined) {
    return;
  }

  const hostName = `${read.target}/${read.hostKey}`;
  let vm: HostState;

  try {
    vm = await readWithin(
      readHostState(read.hostKey),
      options.clock,
      options.readTimeoutMs ?? READ_TIMEOUT_MS,
    );

    options.failingHosts.delete(hostName);
  } catch (error) {
    vm = 'unknown';

    if (!options.failingHosts.has(hostName)) {
      options.failingHosts.add(hostName);

      manager.log(
        `atc could not read the state of the host of session ${read.hostKey} on target ${read.target}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  if (options.isStopped()) {
    return;
  }

  for (const id of collectHostStateUpdates(read, manager.sessions)) {
    manager.updateHeadlessLifecycle(id, { vm });
  }
}

async function readWithin(
  state: Promise<HostState>,
  clock: Pick<Clock, 'schedule'>,
  timeoutMs: number,
): Promise<HostState> {
  const expired = Promise.withResolvers<never>();

  const cancel = clock.schedule(() => {
    expired.reject(new Error(`the read took longer than ${timeoutMs} ms`));
  }, timeoutMs);

  try {
    return await Promise.race([state, expired.promise]);
  } finally {
    cancel();
  }
}
