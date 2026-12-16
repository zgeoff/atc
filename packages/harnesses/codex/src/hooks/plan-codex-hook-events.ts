import type { AdapterEvent } from '@atc/protocol';
import type { HookEvent } from '@atc/protocol/session';
import { z } from 'zod';
import { buildCodexHookEvent } from './build-codex-hook-event';

const CODEX_HOOK_STATE_SCHEMA = z.object({ thread: z.string() });

// Codex reports a null transcript path for an ephemeral thread, such as a side chat, which has no
// rollout. A plain fork also reports its start with source "fork", so the source cannot tell them
// apart, and a payload with no path field at all comes from a Codex that never reports one.
const EPHEMERAL_THREAD_PAYLOAD_SCHEMA = z.object({ transcript_path: z.null() });

type CodexHookState = z.infer<typeof CODEX_HOOK_STATE_SCHEMA>;

interface CodexHookPlan {
  readonly events: readonly [AdapterEvent];
  readonly next?: CodexHookState;
}

export function planCodexHookEvents(hookEvent: HookEvent, previous: unknown): CodexHookPlan {
  const parsed = CODEX_HOOK_STATE_SCHEMA.safeParse(previous);
  const state = parsed.success ? parsed.data : undefined;
  const keep = state === undefined ? {} : { next: state };

  if (EPHEMERAL_THREAD_PAYLOAD_SCHEMA.safeParse(hookEvent.payload).success) {
    return { events: [{ kind: 'heartbeat' }], ...keep };
  }

  const ev = buildCodexHookEvent(hookEvent);
  const thread = ev.agentSessionID;

  if (ev.kind === 'started' && thread !== undefined) {
    return { events: [ev], next: { thread } };
  }

  if (state === undefined || thread === undefined || thread === state.thread) {
    return { events: [ev], ...keep };
  }

  return { events: [{ kind: 'heartbeat' }], ...keep };
}
