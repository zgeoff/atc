import { buildBlockedEvent, buildClaudeStyleHookEvent } from '@atc/plugin-api';
import type { AdapterEvent } from '@atc/protocol';
import type { HookEvent } from '@atc/protocol/session';
import { buildOptionalString } from '@atcx/contract/schema';
import { z } from 'zod';
import { CODEX_HOOKS } from './codex-hooks';

const CODEX_HOOK_PAYLOAD_SCHEMA = z.object({
  session_id: buildOptionalString(),
  source: buildOptionalString(),
  transcript_path: buildOptionalString(),
  prompt: buildOptionalString(),
  last_assistant_message: buildOptionalString(),
  tool_name: buildOptionalString(),
});

type CodexHookPayload = z.infer<typeof CODEX_HOOK_PAYLOAD_SCHEMA>;

export function buildCodexHookEvent(hookEvent: HookEvent): AdapterEvent {
  return buildClaudeStyleHookEvent(hookEvent, {
    hooks: CODEX_HOOKS,
    parsePayload: (payload) => {
      const parsed = CODEX_HOOK_PAYLOAD_SCHEMA.safeParse(payload);

      return parsed.success ? parsed.data : {};
    },
    buildNotification: (base, payload) => {
      const message =
        payload.tool_name === undefined || payload.tool_name === ''
          ? 'waiting for approval'
          : `waiting for approval: ${payload.tool_name}`;

      return buildBlockedEvent(base, message, 'permission');
    },
    buildSources: (payload: CodexHookPayload) => ({
      ...(payload.session_id === undefined ? {} : { nameSource: payload.session_id }),
      ...(payload.transcript_path === undefined
        ? {}
        : { transcriptSource: payload.transcript_path }),
    }),
  });
}
