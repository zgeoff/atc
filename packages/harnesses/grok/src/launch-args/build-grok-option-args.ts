import type { SpawnOptions } from '@atc/plugin-api';
import { buildArgsWithoutFlags } from '@atc/plugin-api';

// The entry's args with the session's model, effort, tools and permission mode in place of the
// entry's own.
export function buildGrokOptionArgs(
  configured: readonly string[],
  opts: Pick<SpawnOptions, 'model' | 'effort' | 'permissionMode' | 'tools'>,
): string[] {
  const replaced = [
    ...(opts.model === undefined ? [] : ['-m', '--model']),
    ...(opts.effort === undefined ? [] : ['--reasoning-effort', '--effort']),
    ...(opts.tools === undefined ? [] : ['--tools']),
    ...(opts.permissionMode === undefined ? [] : ['--permission-mode']),
  ];

  return [
    ...buildArgsWithoutFlags(configured, replaced),
    ...(opts.model === undefined ? [] : ['-m', opts.model]),
    ...(opts.effort === undefined ? [] : ['--reasoning-effort', opts.effort]),
    ...(opts.tools === undefined ? [] : ['--tools', opts.tools.join(',')]),
    ...(opts.permissionMode === undefined ? [] : ['--permission-mode', opts.permissionMode]),
  ];
}
