import type { MessageBridgeHost, UnsettledMessage } from '@atc/plugin-api';
import { applyLeftThreadRecovery } from './apply-left-thread-recovery';
import { applyThreadRecovery } from './apply-thread-recovery';
import type { AppServerConnection } from './create-app-server-connection';
import type { UnconfirmedSends } from './create-unconfirmed-sends';
import type { AppServerTurn } from './parse-app-server-turn';
import type { LeftThreadRecovery } from './plan-left-thread-recovery';
import { planThreadRecovery } from './plan-thread-recovery';
import { readTakenNotices } from './read-taken-notices';

export interface RecoveriesApply {
  readonly config: { readonly session: string; readonly host: MessageBridgeHost };
  readonly left: readonly LeftThreadRecovery[];
  readonly unsettled: readonly UnsettledMessage[];
  readonly turns: readonly AppServerTurn[];
  readonly thread: string | null;
  readonly unconfirmed: Pick<
    UnconfirmedSends,
    'setThread' | 'removeMessages' | 'collectMessages' | 'findThread'
  >;
  readonly unconfirmedMessages: Parameters<UnconfirmedSends['removeMessages']>[0];
  readonly conn: AppServerConnection;
  readonly carried: Map<string, string>;
  readonly replies: Map<string, string>;
  readonly settledTurns: Set<string>;
}

// Nothing awaits a recovery, so a rejection left to escape here would end the daemon.
export async function tryApplyRecoveries(apply: RecoveriesApply): Promise<boolean> {
  const recovery = planThreadRecovery(apply.unsettled, apply.turns);

  // A retry can run after the session moves threads, and it must still find the thread that took
  // each message, or it sends that message again.
  if (apply.thread !== null) {
    for (const message of recovery.acks) {
      apply.unconfirmed.setThread(message, apply.thread);
    }
  }

  try {
    for (const leftRecovery of apply.left) {
      await applyLeftThreadRecovery(apply.config.host, leftRecovery);
    }

    await applyThreadRecovery({
      recovery,
      carried: apply.carried,
      replies: apply.replies,
      settledTurns: apply.settledTurns,
      host: apply.config.host,
    });

    const takenNotices = await readTakenNotices({
      conn: apply.conn,
      unconfirmed: apply.unconfirmed,
      host: apply.config.host,
    });

    for (const notice of takenNotices) {
      await apply.config.host.ackNotice(notice);
    }

    apply.unconfirmed.removeMessages([...apply.unconfirmedMessages, ...recovery.acks]);
  } catch (error) {
    apply.config.host.log(
      `codex app server: recovery of session ${apply.config.session} failed partway, retrying on a new connection (${String(error)})`,
    );

    return false;
  }

  return true;
}
