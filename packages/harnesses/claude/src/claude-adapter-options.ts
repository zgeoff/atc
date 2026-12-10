import type { ClaudeHostPaths } from './claude-host-paths';

export interface ClaudeAdapterOptions extends ClaudeHostPaths {
  readonly bridgeTarget?: string;
}
