import type { MessageBridgeHost, UnsettledMessage } from '@atc/plugin-api';
import { applyLeftThreadRecovery } from './apply-left-thread-recovery';
import { applyThreadRecovery } from './apply-thread-recovery';
import type { UnconfirmedSends } from './create-unconfirmed-sends';
import type { AppServerTurn } from './parse-app-server-turn';
import type { LeftThreadRecovery } from './plan-left-thread-recovery';
import { planThreadRecovery } from './plan-thread-recovery';

export interface RecoveriesApply {
  readonly config: { readonly session: string; readonly host: MessageBridgeHost };
  readonly left: readonly LeftThreadRecovery[];
  readonly unsettled: readonly UnsettledMessage[];
  readonly turns: readonly AppServerTurn[];
  readonly unconfirmed: Pick<UnconfirmedSends, 'removeMessages'>;
  readonly unconfirmedMessages: Parameters<UnconfirmedSends['removeMessages']>[0];
  readonly carried: Map<string, string>;
  readonly replies: Map<string, string>;
  readonly settledTurns: Set<string>;
}

// Answers false, with the failure logged, when the daemon rejects a write partway through, such as
// an ack its store refuses. Nothing awaits a recovery, so a rejection here would end the daemon.
export async function tryApplyRecoveries(apply: RecoveriesApply): Promise<boolean> {
  try {
    for (const recovery of apply.left) {
      await applyLeftThreadRecovery(apply.config.host, recovery);
    }

    apply.unconfirmed.removeMessages(apply.unconfirmedMessages);

    await applyThreadRecovery({
      recovery: planThreadRecovery(apply.unsettled, apply.turns),
      carried: apply.carried,
      replies: apply.replies,
      settledTurns: apply.settledTurns,
      host: apply.config.host,
    });
  } catch (error) {
    apply.config.host.log(
      `codex app server: recovery of session ${apply.config.session} failed partway, retrying on a new connection (${String(error)})`,
    );

    return false;
  }

  return true;
}
