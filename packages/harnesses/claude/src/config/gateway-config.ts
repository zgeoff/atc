import type { AgentID } from '@atc/core';
import type { GatewayAuth } from '@atc/plugin-api';
import type { PermissionMode } from '@atcx/contract';

// the credential never lives here: a helper command supplies it at run time and, with `auth`,
// the target's broker adds it to each request, so it stays out of the file atc writes
export interface GatewayConfig {
  readonly id: AgentID;
  readonly label: string;
  readonly mark: string;
  readonly bin: string;
  readonly args: readonly string[];
  readonly baseURL: string;
  readonly apiKeyHelper?: string;
  readonly env: Readonly<Record<string, string>>;
  readonly settings?: Readonly<Record<string, unknown>>;
  readonly auth?: GatewayAuth;
  readonly pluginDirs?: readonly string[];
  readonly skills?: readonly string[];
  readonly permissionMode?: PermissionMode;
  readonly model?: string;
  readonly effort?: string;
}
