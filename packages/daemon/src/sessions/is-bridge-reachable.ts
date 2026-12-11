import type { AgentAdapter } from '@atc/plugin-api';

// A headless turn gets the daemon's reporter socket as its session bridge, a path that exists only
// on the daemon's own machine, so a turn that uses the bridge runs only on a target that is not
// remote.
export function isBridgeReachable(adapter: AgentAdapter, remote: boolean): boolean {
  return adapter.headless?.usesBridge !== true || !remote;
}
