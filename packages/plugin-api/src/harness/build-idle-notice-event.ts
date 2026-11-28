import type { AdapterEvent } from '@atc/protocol';
import { buildHeartbeatEvent } from './build-heartbeat-event';

// An idle notice sets no state of its own, so it leaves no row in the trail. It ends a wait the
// owner dismissed, because the agent shows its prompt again.
export function buildIdleNoticeEvent(sessionID: string | undefined): AdapterEvent {
  return { ...buildHeartbeatEvent(sessionID), idle: true };
}
