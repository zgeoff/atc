import type { BrokerGrant, CredentialBroker } from '@atc/plugin-api';
import type { RuntimeAuthBinding } from '@atc/store';
import { AtcError } from '@atcx/contract/light';
import { match } from 'ts-pattern';
import type { AuthBinding } from './build-auth-binding';
import { isScopedBinding } from './is-scoped-binding';
import { planRebindGrants } from './plan-rebind-grants';
import type { RuntimeAuthLedger } from './runtime-auth-ledger';
import { tryRevokeGrant } from './try-revoke-grant';

interface RebindAttempt {
  readonly row: RuntimeAuthBinding;
  readonly binding: AuthBinding;
  readonly revision: number;
  readonly attemptID: string;
}

export async function applyRebindGrants(
  ledger: RuntimeAuthLedger,
  host: CredentialBroker,
  attempt: RebindAttempt,
): Promise<void> {
  const row = attempt.row;
  const revision = attempt.revision;
  const attemptID = attempt.attemptID;

  const held = await readHeldGrants(host, row.hostName, attempt.binding);

  for (const step of planRebindGrants(attempt.binding.secrets, held)) {
    await match(step)
      .with({ kind: 'keep' }, async (kept) => {
        await ledger.store.upsertAuthGrant(
          {
            hostKey: row.hostKey,
            secret: kept.secret,
            revision,
            attemptID,
            preexisting: true,
            phase: 'granted',
          },
          ledger.now(),
        );
      })
      .with({ kind: 'grant' }, { kind: 'regrant' }, async (granted) => {
        const secret = granted.secret;

        // A grant made again replaces one the host held before the attempt, so a failed attempt
        // leaves it in place.
        const grant = {
          hostKey: row.hostKey,
          secret: secret.secret,
          revision,
          attemptID,
          preexisting: granted.kind === 'regrant',
        };

        await ledger.store.upsertAuthGrant({ ...grant, phase: 'granting' }, ledger.now());
        await host.createGrant(row.hostName, secret.secret, secret.scope);
        await ledger.store.upsertAuthGrant({ ...grant, phase: 'granted' }, ledger.now());
      })
      .with({ kind: 'revoke' }, async (revoked) => {
        const secret = revoked.secret;
        const grant = { hostKey: row.hostKey, secret, revision, attemptID, preexisting: true };

        await ledger.store.upsertAuthGrant({ ...grant, phase: 'revoking' }, ledger.now());

        if (!(await tryRevokeGrant(host, row.hostName, secret))) {
          await ledger.store.upsertAuthGrant(
            { ...grant, phase: 'revocation_pending' },
            ledger.now(),
          );

          throw new AtcError(
            'auth_revocation_pending',
            `host ${row.hostName} may still hold ${secret}, which the new binding drops`,
            { host: row.hostKey, pending: [secret] },
          );
        }

        await ledger.store.upsertAuthGrant({ ...grant, phase: 'revoked' }, ledger.now());
      })
      .exhaustive();
  }
}

// Only a scoped binding passed the broker's grant scope check, and a broker without that feature
// answers no scope for a grant.
async function readHeldGrants(
  host: CredentialBroker,
  hostName: string,
  binding: AuthBinding,
): Promise<readonly BrokerGrant[]> {
  if (isScopedBinding(binding)) {
    return host.readGrantDetails(hostName);
  }

  const names = await host.readGrants(hostName);

  return names.map((secret) => ({ secret, scope: null, isFiltered: false }));
}
