import type { ClaudeGuestCommandPaths } from '../types';
import { buildGuestSettingsPath } from './build-guest-settings-path';

export function buildGuestCommandPaths(
  directory: string,
  atcArgv: readonly string[] | null,
): ClaudeGuestCommandPaths {
  return {
    settings: buildGuestSettingsPath(directory),
    pluginDir: `${directory}/atc-bridge`,
    mcpConfig: atcArgv === null ? null : `${directory}/mcp.json`,
  };
}
