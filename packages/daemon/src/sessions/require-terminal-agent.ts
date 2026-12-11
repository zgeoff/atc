import type { AgentAdapter } from '@atc/plugin-api';
import { AtcError } from '@atcx/contract/light';

export function requireTerminalAgent(adapter: AgentAdapter): void {
  if (adapter.planSpawn === null) {
    throw new AtcError(
      'unsupported_operation',
      `agent '${adapter.id}' has no terminal, so atc can't adopt its session into one`,
      { agent: adapter.id, problem: 'agent_not_terminal' },
    );
  }
}
