import { formatError } from '@atc/core';
import type { ExecutionProvider } from '@atc/plugin-api';
import type { SessionID, WorkspaceCleanup } from '@atcx/contract';
import { toSettledResult } from '@zgeoff/std';
import type { SessionManager } from './create-session-manager';

interface CheckedWorkspaceRemoval {
  readonly manager: Pick<SessionManager, 'removeClaimedDir'>;
  readonly provider: ExecutionProvider;

  readonly id: SessionID;
  readonly hostKey: SessionID;
  readonly target: string;

  readonly path: string;
  readonly found: readonly string[];
}

export async function removeCheckedWorkspace(
  removal: CheckedWorkspaceRemoval,
): Promise<WorkspaceCleanup> {
  const result = await toSettledResult(
    removal.manager.removeClaimedDir({
      provider: removal.provider,
      id: removal.id,
      hostKey: removal.hostKey,
      target: removal.target,
      directory: removal.path,
    }),
  );

  if (result.status === 'rejected') {
    const reason = `removing it failed: ${formatError(result.reason)}`;

    return { outcome: 'kept', path: removal.path, reasons: [reason] };
  }

  if (!result.value) {
    const reason = "in use: a listed session's directory lies inside it, or it moved";

    return { outcome: 'kept', path: removal.path, reasons: [reason] };
  }

  return { outcome: 'removed', path: removal.path, found: removal.found };
}
