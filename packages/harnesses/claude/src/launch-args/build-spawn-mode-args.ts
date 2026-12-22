import type { SpawnOptions } from '@atc/plugin-api';
import { buildRestoreModeArgs } from './build-restore-mode-args';

// A typed permission mode reaches the launch as its own flag, which wins over a resumed
// session's saved mode.
export function buildSpawnModeArgs(
  opts: SpawnOptions,
  args: readonly string[],
  settings: Readonly<Record<string, unknown>> | undefined,
): string[] {
  return opts.resume === false || opts.permissionMode !== undefined
    ? []
    : buildRestoreModeArgs(args, settings);
}
