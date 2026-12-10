import type { GuestPaths, GuestSpawnPlan, SpawnOptions } from '@atc/plugin-api';

export interface ClaudeGuestCommandPaths {
  readonly settings: string;
  readonly pluginDir: string;

  // null when the launch takes no MCP server.
  readonly mcpConfig: string | null;
}

// The Claude command a guest launch wraps, given the guest's own settings, bridge and MCP files.
export type ClaudeGuestCommand = (paths: ClaudeGuestCommandPaths) => readonly string[];

// Plans a guest launch that wraps the given command, with the files and env a terminal launch on
// the guest gets; null when the guest can't run one.
export type PlanClaudeGuestLaunch = (
  opts: SpawnOptions,
  guest: GuestPaths,
  command: ClaudeGuestCommand,
) => GuestSpawnPlan | null;
