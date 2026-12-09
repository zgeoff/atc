import type { DaemonID, SessionID } from '@atcx/contract';
import { toDaemonID, toSessionID } from '@atcx/contract';
import type { Transaction } from 'kysely';
import type { StateStoreSchema } from '../sqlite/state-store-schema';
import { OWNER_EPOCH, readStaleOwner } from './read-stale-owner';
import { StaleOwnershipError } from './stale-ownership-error';

export async function requireCurrentOwnership(
  trx: Transaction<StateStoreSchema>,
  daemonID: DaemonID,
  sessionIDs: readonly SessionID[],
): Promise<void> {
  if (sessionIDs.length === 0) {
    return;
  }

  const stale = await readStaleOwner(trx, daemonID, sessionIDs);

  if (stale !== undefined) {
    throw new StaleOwnershipError({
      sessionID: toSessionID(stale.session_id),
      ownerDaemonID: toDaemonID(stale.daemon_id),
      ownerEpoch: stale.owner_epoch,
      writerDaemonID: daemonID,
      writerEpoch: OWNER_EPOCH,
    });
  }
}
