import type { PermissionMode } from '@atcx/contract';
import { AtcError } from '@atcx/contract/light';
import { isOneOf } from '@zgeoff/std';
import { PI_TOOL_NAMES } from '../constants';
import type { PiToolName } from '../types';

// pi asks no permission, so the host enforces a mode by the tools it enables: plan reads only, and
// a mode that would ask before an edit has no pi equivalent.
export function pickPiTools(
  permissionMode: PermissionMode | undefined,
  tools: readonly string[] | undefined,
): readonly PiToolName[] {
  const requested = tools ?? PI_TOOL_NAMES;
  const unknown = requested.find((tool) => !isOneOf(tool, PI_TOOL_NAMES));

  if (unknown !== undefined) {
    throw new AtcError(
      'unsupported_operation',
      `pi has no tool '${unknown}': use ${PI_TOOL_NAMES.join(', ')}`,
    );
  }

  const named = PI_TOOL_NAMES.filter((tool) => requested.includes(tool));

  if (
    permissionMode === undefined ||
    permissionMode === 'dontAsk' ||
    permissionMode === 'bypassPermissions'
  ) {
    return named;
  }

  if (permissionMode === 'plan') {
    return named.filter((tool) => tool === 'read');
  }

  throw new AtcError(
    'unsupported_operation',
    `pi asks no permission, so it takes no permissionMode '${permissionMode}': use dontAsk, bypassPermissions or plan`,
  );
}
