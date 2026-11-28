import { sql } from 'kysely';
import type { Kysely } from 'kysely';
import type { StateStoreSchema } from './state-store-schema';

// The old trail never stored a notice's type, so it cannot tell a permission prompt from an idle
// notice. The old daemon showed every notice as needing the owner, so each old notice row becomes
// blocked: that keeps what the owner saw and never hides a prompt that still waits.
export async function updateEventKindsToStateWords(db: Kysely<StateStoreSchema>): Promise<void> {
  await sql`UPDATE events SET kind = 'error' WHERE kind = 'needs-input' AND lower(event) IN ('turnfailed', 'stopfailure')`.execute(
    db,
  );

  await sql`UPDATE events SET kind = 'blocked' WHERE kind = 'needs-input'`.execute(db);
  await sql`UPDATE events SET kind = 'working' WHERE kind = 'prompt-submitted'`.execute(db);
  await sql`UPDATE events SET kind = 'done' WHERE kind = 'turn-done'`.execute(db);
}
