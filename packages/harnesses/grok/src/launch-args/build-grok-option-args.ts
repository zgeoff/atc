import type { SpawnOptions } from '@atc/plugin-api';
import { buildArgsWithoutFlags } from '@atc/plugin-api';

// Grok lets always-approve win over any --permission-mode, and --disallowed-tools win over
// --tools, so a session's typed value drops these from the entry's args too.
const ALWAYS_APPROVE_FLAGS = new Set(['--yolo', '--always-approve']);

// The entry's args with the session's model, effort, tools and permission mode in place of the
// entry's own.
export function buildGrokOptionArgs(
  configured: readonly string[],
  opts: Pick<SpawnOptions, 'model' | 'effort' | 'permissionMode' | 'tools'>,
): string[] {
  const replaced = [
    ...(opts.model === undefined ? [] : ['-m', '--model']),
    ...(opts.effort === undefined ? [] : ['--reasoning-effort', '--effort']),
    ...(opts.tools === undefined ? [] : ['--tools', '--disallowed-tools']),
    ...(opts.permissionMode === undefined ? [] : ['--permission-mode']),
  ];

  const kept =
    opts.permissionMode === undefined
      ? configured
      : configured.filter((arg) => !ALWAYS_APPROVE_FLAGS.has(arg));

  return [
    ...buildArgsWithoutFlags(kept, replaced),
    ...(opts.model === undefined ? [] : ['-m', opts.model]),
    ...(opts.effort === undefined ? [] : ['--reasoning-effort', opts.effort]),
    ...(opts.tools === undefined ? [] : ['--tools', opts.tools.join(',')]),
    ...(opts.permissionMode === undefined ? [] : ['--permission-mode', opts.permissionMode]),
  ];
}
