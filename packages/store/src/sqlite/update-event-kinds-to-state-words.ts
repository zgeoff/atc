import { sql } from 'kysely';
import type { Kysely } from 'kysely';
import type { StateStoreSchema } from './state-store-schema';

// A notice that is no permission prompt sets no state now, so its row keeps no kind. The adapters
// read a permission prompt from the hook name, or from a message that names the permission, and
// the screen check records only prompts that wait for an answer.
export async function updateEventKindsToStateWords(db: Kysely<StateStoreSchema>): Promise<void> {
  await sql`UPDATE events SET kind = 'error' WHERE kind = 'needs-input' AND lower(event) IN ('turnfailed', 'stopfailure')`.execute(
    db,
  );

  await sql`UPDATE events SET kind = 'blocked' WHERE kind = 'needs-input' AND (event IN ('PermissionRequest', 'Screen') OR lower(coalesce(message, '')) LIKE '%permission%' OR lower(coalesce(detail, '')) LIKE '%permission%' OR lower(coalesce(detail, '')) LIKE 'waiting for approval%')`.execute(
    db,
  );

  await sql`UPDATE events SET kind = NULL WHERE kind = 'needs-input'`.execute(db);
  await sql`UPDATE events SET kind = 'working' WHERE kind = 'prompt-submitted'`.execute(db);
  await sql`UPDATE events SET kind = 'done' WHERE kind = 'turn-done'`.execute(db);
}
