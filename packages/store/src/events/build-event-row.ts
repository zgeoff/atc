import { isRecord } from '@atc/core';
import type { AdapterEvent } from '@atc/protocol';
import type { HookEvent } from '@atc/protocol/session';
import type { Insertable } from 'kysely';
import type { StateStoreSchema } from '../sqlite/state-store-schema';

export function buildEventRow(
  hookEvent: HookEvent,
  ev: Readonly<AdapterEvent> | null,
  at: number,
): Insertable<StateStoreSchema['events']> {
  const payload = isRecord(hookEvent.payload) ? hookEvent.payload : {};
  const rawMessage = payload['message'];
  const rawSessionID = payload['session_id'] ?? payload['sessionId'];

  return {
    ts: new Date(at).toISOString(),
    atc_id: hookEvent.atcId,
    event: hookEvent.event,
    message: typeof rawMessage === 'string' ? rawMessage : null,
    session_id: typeof rawSessionID === 'string' ? rawSessionID : null,
    kind: ev === null ? null : ev.kind,
    detail: ev?.detail ?? null,
  };
}
