import type { PermissionMode } from '@atcx/contract';

export interface TurnSettings {
  readonly model?: string;
  readonly effort?: string;
  readonly permissionMode?: PermissionMode;
}

interface TurnParams {
  readonly model?: string;
  readonly effort?: string;
  readonly approvalPolicy?: 'never';
  readonly sandboxPolicy?: { readonly type: 'dangerFullAccess' };
}

// A turn the bridge starts takes the session's settings itself, since the terminal's flags reach
// only the turns the terminal starts. bypassPermissions is the App Server's form of Codex's
// --dangerously-bypass-approvals-and-sandbox; default leaves both to the server's config.
export function buildTurnParams(settings: TurnSettings): TurnParams {
  return {
    ...(settings.model === undefined ? {} : { model: settings.model }),
    ...(settings.effort === undefined ? {} : { effort: settings.effort }),
    ...(settings.permissionMode === 'bypassPermissions'
      ? { approvalPolicy: 'never', sandboxPolicy: { type: 'dangerFullAccess' } }
      : {}),
  };
}
