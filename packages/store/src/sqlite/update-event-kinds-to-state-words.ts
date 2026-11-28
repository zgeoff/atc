import { sql } from 'kysely';
import type { Kysely } from 'kysely';
import type { StateStoreSchema } from './state-store-schema';

// The old trail kept a notice's message but not its type, so a permission prompt is read from the
// hook that raised it, or from a message that asks for an answer or names the permission it needs.
// A notice that is no permission prompt sets no state now, so its row keeps no kind.
export async function updateEventKindsToStateWords(db: Kysely<StateStoreSchema>): Promise<void> {
  await sql`UPDATE events SET kind = 'error' WHERE kind = 'needs-input' AND lower(event) IN ('turnfailed', 'stopfailure')`.execute(
    db,
  );

  await sql`UPDATE events SET kind = 'blocked' WHERE kind = 'needs-input' AND (event IN ('PermissionRequest', 'Screen') OR lower(coalesce(message, '')) LIKE '%needs%permission%' OR rtrim(coalesce(message, '')) LIKE '%?' OR rtrim(coalesce(detail, '')) LIKE '%?' OR lower(coalesce(detail, '')) LIKE 'waiting for approval%')`.execute(
    db,
  );

  await sql`UPDATE events SET kind = NULL WHERE kind = 'needs-input'`.execute(db);
  await sql`UPDATE events SET kind = 'working' WHERE kind = 'prompt-submitted'`.execute(db);
  await sql`UPDATE events SET kind = 'done' WHERE kind = 'turn-done'`.execute(db);
}
