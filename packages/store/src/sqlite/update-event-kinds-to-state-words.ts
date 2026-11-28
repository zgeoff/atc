import { sql } from 'kysely';
import type { Kysely } from 'kysely';
import type { StateStoreSchema } from './state-store-schema';

// The old trail kept a notice's message but not its type, so a permission prompt is read from what
// only a prompt produced: Codex's approval hook, the screen detector, Claude's own wording, and any
// Grok notice. Every other notice sets no state now, so its row keeps no kind.
export async function updateEventKindsToStateWords(db: Kysely<StateStoreSchema>): Promise<void> {
  await sql`UPDATE events SET kind = 'error' WHERE kind = 'needs-input' AND lower(event) IN ('turnfailed', 'stopfailure')`.execute(
    db,
  );

  await sql`UPDATE events SET kind = 'blocked' WHERE kind = 'needs-input' AND (event IN ('PermissionRequest', 'Screen') OR lower(coalesce(message, '')) LIKE '%needs your permission%' OR EXISTS (SELECT 1 FROM fleet WHERE fleet.session_id = events.atc_id AND fleet.agent = 'grok'))`.execute(
    db,
  );

  await sql`UPDATE events SET kind = NULL WHERE kind = 'needs-input'`.execute(db);
  await sql`UPDATE events SET kind = 'working' WHERE kind = 'prompt-submitted'`.execute(db);
  await sql`UPDATE events SET kind = 'done' WHERE kind = 'turn-done'`.execute(db);
}
