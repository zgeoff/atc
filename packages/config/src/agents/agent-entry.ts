import type { AgentID } from '@atc/core';
import type { GatewayAuth, PluginDefinition } from '@atc/plugin-api';
import type { PermissionMode } from '@atcx/contract';

export type AgentKind = 'claude' | 'codex' | 'grok' | 'pi';

export interface ClaudeMCPServer {
  readonly name: string;
  readonly url: string;
  readonly profile: string;
  readonly header: string;
}

export interface AgentEntry {
  readonly id: AgentID;
  readonly kind: AgentKind;
  readonly label: string;
  readonly mark: string;
  readonly bin: string;
  readonly args: readonly string[];
  readonly env: Readonly<Record<string, string>>;
  readonly settings?: Readonly<Record<string, unknown>>;
  readonly baseURL?: string;
  readonly apiKeyHelper?: string;
  readonly auth?: GatewayAuth;
  readonly mcpServers?: readonly ClaudeMCPServer[];
  readonly appServer?: boolean;

  // Only Claude agents use this; each entry must be an absolute path or start with ~/ for the home.
  readonly pluginDirs?: readonly string[];

  // Each a skill folder on the daemon's machine: an absolute path, or one that starts with ~/.
  readonly skills?: readonly string[];

  // The defaults a spawn's own values replace.
  readonly permissionMode?: PermissionMode;
  readonly model?: string;
  readonly effort?: string;
}

// The values of the entry's options that the agent's harness honours.
export interface AgentOptionValues {
  readonly permissionModes: readonly PermissionMode[];

  // null for a harness that takes any effort name.
  readonly effortLevels: readonly string[] | null;
}

export interface ParsedAgentEntry {
  readonly entry: AgentEntry;
  readonly warnings: readonly string[];
}

export type HarnessPlugin = PluginDefinition<'harness', ParsedAgentEntry>;

export type AgentConfigPlugin = Pick<HarnessPlugin, 'id' | 'configFields' | 'configSchema'>;
