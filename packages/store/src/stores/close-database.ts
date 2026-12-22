import type { Clock } from '@zgeoff/std';
import type { Kysely } from 'kysely';
import type { StateStoreSchema } from '../sqlite/state-store-schema';

// The limit keeps a query that never ends from holding a stop open. A query still
// queued behind one stays queued, and rejects only if the connection is released.
export async function closeDatabase(
  db: Kysely<StateStoreSchema>,
  limitMs: number,
  clock: Pick<Clock, 'schedule'>,
): Promise<void> {
  const expired = Promise.withResolvers<void>();
  const cancelLimit = clock.schedule(expired.resolve, limitMs);

  // Kysely hands the connection out in request order, so taking it once waits
  // out every query queued before this call.
  const destroyed = (async () => {
    await db.connection().execute(() => Promise.resolve());
    await db.destroy();
  })();

  try {
    await Promise.race([destroyed, expired.promise]);
  } finally {
    cancelLimit();
  }
}
