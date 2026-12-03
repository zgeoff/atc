import type { TargetEntry } from '@atcx/contract';

export function buildMockTargetEntry(overrides: Partial<TargetEntry> = {}): TargetEntry {
  return {
    id: 'local',
    provider: 'local-pty',
    identity: 'local-pty:test',
    available: true,
    remote: false,
    default: false,
    capabilities: {
      spawn: true,
      attach: true,
      input: true,
      resize: true,
      kill: true,
      transfer: true,
      run: true,
      headless: true,
      suspend: false,
      destroy: false,
      relay: false,
    },
    brokerAuth: false,
    ...overrides,
  };
}
