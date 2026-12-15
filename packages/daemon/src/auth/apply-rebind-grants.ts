import type { CredentialBroker } from '@atc/plugin-api';
import type { RuntimeAuthBinding } from '@atc/store';
import { AtcError } from '@atcx/contract/light';
import { match } from 'ts-pattern';
import type { AuthBinding } from './build-auth-binding';
import { planRebindGrants } from './plan-rebind-grants';
import { readHeldGrants } from './read-held-grants';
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
      .with({ kind: 'keep' }, () => Promise.resolve())
      .with({ kind: 'grant' }, async (granted) => {
        const secret = granted.secret;

        const grant = {
          hostKey: row.hostKey,
          secret: secret.secret,
          revision,
          attemptID,
          preexisting: false,
        };

        await ledger.store.upsertAuthGrant({ ...grant, phase: 'granting' }, ledger.now());
        await host.createGrant(row.hostName, secret.secret, secret.scope);
        await ledger.store.upsertAuthGrant({ ...grant, phase: 'granted' }, ledger.now());
      })
      .with({ kind: 'regrant' }, async (regranted) => {
        const secret = regranted.secret;

        // A failed attempt grants the held scope and filter back, after a restart too, so the row
        // records them before the grant replaces them.
        const grant = {
          hostKey: row.hostKey,
          secret: secret.secret,
          revision,
          attemptID,
          preexisting: true,
          heldGrant: JSON.stringify({
            scope: regranted.held.scope,
            filter: regranted.held.filter,
          }),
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
