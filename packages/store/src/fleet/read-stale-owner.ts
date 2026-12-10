import type { DaemonID, SessionID } from '@atcx/contract';
import type { Transaction } from 'kysely';
import type { StateStoreSchema } from '../sqlite/state-store-schema';

export const OWNER_EPOCH = 1;

// The first of the sessions that another daemon, or another epoch of this one, owns.
export function readStaleOwner(
  trx: Transaction<StateStoreSchema>,
  daemonID: DaemonID,
  sessionIDs: readonly SessionID[],
) {
  return trx
    .selectFrom('session_owner')
    .select(['session_id', 'daemon_id', 'owner_epoch'])
    .where('session_id', 'in', sessionIDs)
    .where((eb) => eb.or([eb('daemon_id', '!=', daemonID), eb('owner_epoch', '!=', OWNER_EPOCH)]))
    .executeTakeFirst();
}
