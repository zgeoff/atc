import { getRecord } from '@atc/core/test-utils/get-record';
import type { AgentAdapter } from '@atc/plugin-api';
import { buildMockAgentAdapter } from '@atc/plugin-api/test-utils/build-mock-agent-adapter';
import { toAgentSessionID } from '@atcx/contract';

export function buildStubAttentionAdapter(overrides: Partial<AgentAdapter> = {}): AgentAdapter {
  return buildMockAgentAdapter({
    takesMessages: true,
    planHookEvents: (hook) => {
      if (hook.event === 'SessionStart') {
        const agentSessionID = toAgentSessionID(
          String(getRecord({ ...hook }, 'payload')['session_id']),
        );

        return { events: [{ kind: 'started', agentSessionID }] };
      }

      return { events: [{ kind: hook.event === 'Notification' ? 'blocked' : 'working' }] };
    },
    planResumeCommand: () => 'claude --resume',
    ...overrides,
  });
}
