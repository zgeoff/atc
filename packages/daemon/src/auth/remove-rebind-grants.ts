import type { CredentialBroker } from '@atc/plugin-api';
import type { SessionID } from '@atcx/contract';
import { parseHeldGrant } from './parse-held-grant';
import type { RuntimeAuthLedger } from './runtime-auth-ledger';
import { tryRevokeGrant } from './try-revoke-grant';

interface RebindGrantsRemoval {
  readonly hostKey: SessionID;
  readonly hostName: string;
  readonly attemptID: string;
}

export async function removeRebindGrants(
  ledger: RuntimeAuthLedger,
  host: CredentialBroker | null,
  removal: RebindGrantsRemoval,
): Promise<void> {
  const hostKey = removal.hostKey;
  const hostName = removal.hostName;
  const attemptID = removal.attemptID;

  const grants = await ledger.store.readAuthGrants(hostKey);

  const attempted = grants.filter((grant) => grant.attemptID === attemptID);

  const added = attempted.filter(
    (grant) =>
      !grant.preexisting &&
      (grant.phase === 'granting' ||
        grant.phase === 'granted' ||
        grant.phase === 'uncertain' ||
        grant.phase === 'revocation_pending'),
  );

  for (const grant of added) {
    const revoked = host === null ? false : await tryRevokeGrant(host, hostName, grant.secret);

    await ledger.store.upsertAuthGrant(
      { ...grant, phase: revoked ? 'revoked' : 'revocation_pending' },
      ledger.now(),
    );
  }

  if (host === null) {
    return;
  }

  for (const grant of attempted) {
    const held = parseHeldGrant(grant.heldGrant);

    if (
      held !== null &&
      grant.preexisting &&
      (grant.phase === 'granting' || grant.phase === 'granted')
    ) {
      // When the broker refuses the restore, such as for a github-app grant its upgrade left with no
      // scope, the attempt's grant comes off, so the guest never keeps access the rebind added. The
      // failed rebind blocks every launch until the next rebind grants it again.
      const restored = await host
        .createGrant(hostName, grant.secret, held.scope ?? undefined, held.filter ?? undefined)
        .then(() => true)
        .catch(() => false);

      if (!restored) {
        await tryRevokeGrant(host, hostName, grant.secret);
      }
    }
  }
}
