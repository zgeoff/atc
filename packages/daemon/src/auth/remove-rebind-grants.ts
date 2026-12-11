import type { CredentialBroker } from '@atc/plugin-api';
import type { SessionID } from '@atcx/contract';
import { parseBoundScopes } from './parse-bound-scopes';
import type { RuntimeAuthLedger } from './runtime-auth-ledger';
import { tryRevokeGrant } from './try-revoke-grant';

interface RebindGrantsRemoval {
  readonly hostKey: SessionID;
  readonly hostName: string;
  readonly attemptID: string;

  // the binding the host held before the attempt
  readonly bindingJSON: string;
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

  // A grant the attempt made again may cover other repos than the binding the host keeps.
  const scopes = parseBoundScopes(removal.bindingJSON);

  for (const grant of attempted) {
    const scope = scopes.get(grant.secret);

    if (
      scope !== undefined &&
      grant.preexisting &&
      (grant.phase === 'granting' || grant.phase === 'granted')
    ) {
      // A restore that fails leaves the host on the failed rebind, whose launch check refuses the
      // scope until the next rebind restores it again.
      await host.createGrant(hostName, grant.secret, scope).catch(() => {});
    }
  }
}
