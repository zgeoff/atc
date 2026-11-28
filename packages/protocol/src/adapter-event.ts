import type { AgentSessionID } from '@atcx/contract';

export interface AdapterEvent {
  // a heartbeat carries a report that sets no state and leaves no row in the event trail
  kind: 'started' | 'working' | 'done' | 'blocked' | 'error' | 'ended' | 'heartbeat';
  agentSessionID?: AgentSessionID;
  message?: string;

  // what a blocked event waits for; set only on a blocked event
  blockedKind?: 'permission' | 'question' | 'auth';

  detail?: string;

  nameSource?: string;

  transcriptSource?: string;

  result?: string;
}
