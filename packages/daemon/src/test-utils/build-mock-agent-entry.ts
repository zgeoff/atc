import type { AgentEntry } from '@atcx/contract';

export function buildMockAgentEntry(overrides: Partial<AgentEntry> = {}): AgentEntry {
  return {
    id: 'claude',
    label: 'Claude',
    kind: 'claude',
    installed: true,
    brokerAuth: false,
    brokerRequired: false,
    spawnTargets: ['local'],
    capabilities: {
      spawn: true,
      readTranscript: true,
      message: true,
      attach: true,
      screen: true,
      input: true,
    },
    models: null,
    spawnOptions: {
      model: {
        supported: true,
        values: null,
        examples: [],
        default: null,
        backendEffect: 'applied',
        note: null,
        available: true,
      },
      effort: {
        supported: true,
        values: ['low', 'high'],
        examples: [],
        default: null,
        backendEffect: 'applied',
        note: null,
        available: true,
      },
      pluginDirs: {
        supported: true,
        values: null,
        examples: [],
        default: null,
        backendEffect: 'applied',
        note: null,
        available: true,
      },
      tools: {
        supported: true,
        values: null,
        examples: [],
        default: null,
        backendEffect: 'applied',
        note: null,
        available: true,
      },
    },
    ...overrides,
  };
}
