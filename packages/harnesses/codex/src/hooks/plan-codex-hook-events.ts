import type { AdapterEvent } from '@atc/protocol';
import type { HookEvent } from '@atc/protocol/session';
import { z } from 'zod';
import { buildCodexHookEvent } from './build-codex-hook-event';

const CODEX_HOOK_STATE_SCHEMA = z.object({ thread: z.string() });

// Codex 0.177.4 starts an ephemeral fork, such as a side chat, with source "fork" and a null
// transcript path, because it has no rollout. A plain fork reports a path, and Codex also sends a
// null path for any thread whose rollout lookup fails, so neither field alone marks a side chat.
const EPHEMERAL_FORK_START_SCHEMA = z.object({
  source: z.literal('fork'),
  transcript_path: z.null(),
});

type CodexHookState = z.infer<typeof CODEX_HOOK_STATE_SCHEMA>;

interface CodexHookPlan {
  readonly events: readonly [AdapterEvent];
  readonly next?: CodexHookState;
}

export function planCodexHookEvents(hookEvent: HookEvent, previous: unknown): CodexHookPlan {
  const parsed = CODEX_HOOK_STATE_SCHEMA.safeParse(previous);
  const state = parsed.success ? parsed.data : undefined;
  const keep = state === undefined ? {} : { next: state };

  if (
    hookEvent.event === 'SessionStart' &&
    EPHEMERAL_FORK_START_SCHEMA.safeParse(hookEvent.payload).success
  ) {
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
