import type { AgentSessionID } from '@atcx/contract';

export interface AdapterEvent {
  // a heartbeat carries a report that sets no state and leaves no row in the event trail
  kind: 'started' | 'working' | 'done' | 'blocked' | 'error' | 'ended' | 'heartbeat';
  agentSessionID?: AgentSessionID;

  // set only on a started event: the agent says that the conversation began empty, neither resumed
  // nor forked from another
  isNewConversation?: true;
  message?: string;

  // what a blocked event waits for; set only on a blocked event, and absent when the cause is
  // unknown
  blocked?: { kind: 'permission' | 'question' | 'auth' };

  // set only on a heartbeat: the agent shows its prompt again, which ends a wait that the owner
  // dismissed
  idle?: true;

  detail?: string;

  nameSource?: string;

  transcriptSource?: string;

  result?: string;
}
