import type { AgentID } from '@atc/core';
import type { AgentAdapter, ExecutionProvider } from '@atc/plugin-api';
import { AtcError } from '@atcx/contract/light';
import { isBridgeReachable } from './is-bridge-reachable';

export function requireSpawnMode(
  mode: 'pty' | 'headless',
  agent: AgentID,
  adapter: AgentAdapter,
  provider: ExecutionProvider,
): void {
  if (mode === 'pty') {
    if (adapter.planSpawn === null) {
      throw new AtcError(
        'unsupported_operation',
        `agent '${agent}' has no terminal, so it runs only headless turns; spawn it with mode 'headless'`,
        { agent, problem: 'agent_not_terminal' },
      );
    }

    return;
  }

  if (adapter.headless === null) {
    throw new AtcError(
      'unsupported_operation',
      `agent '${agent}' has no headless capability, so it runs only in a terminal; spawn it with mode 'pty'`,
      { agent, problem: 'agent_not_headless' },
    );
  }

  if (!provider.capabilities.headless || provider.startProcess === undefined) {
    throw new AtcError(
      'unsupported_operation',
      `the ${provider.kind} execution provider runs no headless turn; spawn the session on a target that does, or with mode 'pty'`,
      { provider: provider.kind, problem: 'target_not_headless' },
    );
  }

  if (!isBridgeReachable(adapter, provider.remote)) {
    throw new AtcError(
      'unsupported_operation',
      `agent '${agent}' reaches the daemon over the session bridge, which a turn on the ${provider.kind} execution provider can't reach yet; spawn it on the local target`,
      { agent, provider: provider.kind, problem: 'target_not_headless' },
    );
  }
}
