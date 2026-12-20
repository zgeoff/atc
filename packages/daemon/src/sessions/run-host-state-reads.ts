import type { HostState } from '@atc/plugin-api';
import { collectHostStateReads } from './collect-host-state-reads';
import type { HostStateRead } from './collect-host-state-reads';
import type { SessionManager } from './create-session-manager';
import type { Session } from './session';

type HostStateManager = Pick<
  SessionManager,
  'sessions' | 'findProvider' | 'findExecutionRefusal' | 'updateHeadlessLifecycle' | 'log'
>;

interface HostStateReadOptions {
  // A read that outlives the daemon publishes nothing.
  readonly isStopped: () => boolean;

  readonly readTimeoutMs?: number;
}

// A headless session's host can sleep between turns with no process of atc's on it to see that,
// so the daemon asks each such host's provider, which answers without waking the host.
export async function runHostStateReads(
  manager: HostStateManager,
  options: HostStateReadOptions,
): Promise<void> {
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
}

const READ_TIMEOUT_MS = 10 * 1000;

async function runHostStateRead(
  manager: HostStateManager,
  read: HostStateRead,
  options: HostStateReadOptions,
): Promise<void> {
  const owner = manager.sessions.find((session) => session.id === read.sessions[0]?.id);

  const readHostState =
    owner === undefined ? undefined : manager.findProvider(owner)?.readHostState;

  if (readHostState === undefined) {
    return;
  }

  let vm: HostState;

  try {
    vm = await readWithin(readHostState(read.hostKey), options.readTimeoutMs ?? READ_TIMEOUT_MS);
  } catch (error) {
    vm = 'unknown';

    if (owner?.vm !== 'unknown') {
      manager.log(
        `atc could not read the state of the host of session ${read.hostKey} on target ${read.target}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  // A terminal or a turn that started on the host during the read woke it.
  const isHostBusy = manager.sessions.some(
    (session) =>
      session.hostKey === read.hostKey &&
      session.target === read.target &&
      (session.pty !== null || session.turnRunning),
  );

  if (options.isStopped() || isHostBusy) {
    return;
  }

  for (const view of read.sessions) {
    const session = manager.sessions.find((x) => x.id === view.id);

    if (session !== undefined && isReadCurrent(view.vm, session)) {
      manager.updateHeadlessLifecycle(view.id, { vm });
    }
  }
}

async function readWithin(state: Promise<HostState>, timeoutMs: number): Promise<HostState> {
  const expired = Promise.withResolvers<never>();

  const timer = setTimeout(() => {
    expired.reject(new Error(`the read took longer than ${timeoutMs} ms`));
  }, timeoutMs);

  timer.unref();

  try {
    return await Promise.race([state, expired.promise]);
  } finally {
    clearTimeout(timer);
  }
}

// A turn, a terminal or a mode change since the read began reported the host itself.
function isReadCurrent(
  vmAtRead: Session['vm'],
  session: Pick<Session, 'mode' | 'pty' | 'turnRunning' | 'vm'>,
): boolean {
  return (
    session.mode === 'headless' &&
    session.pty === null &&
    !session.turnRunning &&
    session.vm === vmAtRead
  );
}
