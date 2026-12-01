import type { DaemonContext } from '../types';
import { buildMockAgentEntry } from './build-mock-agent-entry';
import { buildMockTargetEntry } from './build-mock-target-entry';

type AgentList = ReturnType<DaemonContext['collectAgents']>;

export function buildMockAgentList(overrides: Partial<AgentList> = {}): AgentList {
  return {
    daemon: { hostname: 'workbench', platform: 'linux', arch: 'x64', build: 'atc/test' },
    agents: [buildMockAgentEntry()],
    targets: [buildMockTargetEntry()],
    spawnDefaults: { agent: 'claude', target: 'local' },
    configRevision: 'rev-1',
    targetErrors: [],
    sources: [],
    ...overrides,
  };
}
