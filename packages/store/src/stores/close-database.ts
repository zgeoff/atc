import type { Kysely } from 'kysely';
import type { StateStoreSchema } from '../sqlite/state-store-schema';

// Waits for the queries already queued on the one connection, then destroys the
// database. It gives up after the limit, so a query that never ends can't hold
// a stop open, and the queries still queued then reject once the handle closes.
export async function closeDatabase(db: Kysely<StateStoreSchema>, limitMs: number): Promise<void> {
  const expired = Promise.withResolvers<void>();
  const timer = setTimeout(expired.resolve, limitMs);

  // Kysely hands the connection out in request order, so taking it once waits
  // out every query queued before this call.
  const destroyed = (async () => {
    await db.connection().execute(() => Promise.resolve());
    await db.destroy();
  })();

  try {
    await Promise.race([destroyed, expired.promise]);
  } finally {
    clearTimeout(timer);
  }
}
