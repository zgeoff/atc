import type { SpawnOptions } from '@atc/plugin-api';
import { buildArgsWithoutFlags } from '@atc/plugin-api';

const MODEL_FLAGS = ['-m', '--model'];
const BYPASS_FLAG = '--dangerously-bypass-approvals-and-sandbox';

const BYPASS_FLAGS = new Set([BYPASS_FLAG, '--yolo']);

// The entry's args with the session's model, effort and permission mode in place of the entry's
// own. Codex's default mode is no flag, so a typed default drops any bypass flag the args hold.
export function buildCodexOptionArgs(
  configured: readonly string[],
  opts: Pick<SpawnOptions, 'model' | 'effort' | 'permissionMode'>,
): string[] {
  const withoutModel =
    opts.model === undefined ? [...configured] : buildArgsWithoutFlags(configured, MODEL_FLAGS);

  const kept =
    opts.permissionMode === undefined
      ? withoutModel
      : withoutModel.filter((arg) => !BYPASS_FLAGS.has(arg));

  return [
    ...kept,
    ...(opts.model === undefined ? [] : ['-m', opts.model]),
    ...(opts.effort === undefined
      ? []
      : ['-c', `model_reasoning_effort=${JSON.stringify(opts.effort)}`]),
    ...(opts.permissionMode === 'bypassPermissions' ? [BYPASS_FLAG] : []),
  ];
}
