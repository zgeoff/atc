import type { AdapterEvent } from '@atc/protocol';
import type { HookEvent } from '@atc/protocol/session';
import { match } from 'ts-pattern';
import { buildDoneEvent } from './build-done-event';
import { buildErrorEvent } from './build-error-event';
import { buildHeartbeatEvent } from './build-heartbeat-event';
import { buildWorkingEvent } from './build-working-event';

export type ClaudeStyleHook =
  | 'SessionStart'
  | 'Notification'
  | 'Stop'
  | 'TurnFailed'
  | 'UserPromptSubmit'
  | 'SessionEnd';

export interface ClaudeStyleHookPayload {
  readonly session_id?: string | undefined;
  readonly source?: string | undefined;
  readonly prompt?: string | undefined;
  readonly last_assistant_message?: string | undefined;
  readonly error?: string | undefined;
  readonly error_details?: string | undefined;
}

export interface ClaudeStyleHookRules<P extends ClaudeStyleHookPayload> {
  readonly hooks: Readonly<Record<string, ClaudeStyleHook>>;

  readonly parsePayload: (payload: unknown) => P;

  // a notification that is no permission prompt sets no state, so it returns a heartbeat
  readonly buildNotification: (base: Readonly<AdapterEvent>, payload: P) => AdapterEvent;
  readonly buildSources: (payload: P) => Pick<AdapterEvent, 'nameSource' | 'transcriptSource'>;
}

// The other sources, "resume", "fork" and "compact", start on turns that already exist.
const NEW_CONVERSATION_SOURCES = new Set(['startup', 'clear']);

export function buildClaudeStyleHookEvent<P extends ClaudeStyleHookPayload>(
  hookEvent: HookEvent,
  rules: ClaudeStyleHookRules<P>,
): AdapterEvent {
  const payload = rules.parsePayload(hookEvent.payload);
  const base = buildHeartbeatEvent(payload.session_id);
  const named: AdapterEvent = { ...base, ...rules.buildSources(payload) };
  const hook = findClaudeStyleHook(hookEvent.event, rules.hooks);

  if (hook === null) {
    return base;
  }

  return match(hook)
    .with('SessionStart', (): AdapterEvent => ({
      ...named,
      kind: 'started',
      ...(NEW_CONVERSATION_SOURCES.has(payload.source ?? '')
        ? { isNewConversation: true as const }
        : {}),
    }))
    .with('Notification', () => rules.buildNotification(base, payload))
    .with('Stop', () => buildDoneEvent(named, payload.last_assistant_message))
    .with('TurnFailed', () => buildErrorEvent(named, pickTurnFailureMessage(payload)))
    .with('UserPromptSubmit', () => buildWorkingEvent(named, payload.prompt))
    .with('SessionEnd', (): AdapterEvent => ({ ...base, kind: 'ended' }))
    .exhaustive();
}

function findClaudeStyleHook(
  event: string,
  hooks: Readonly<Record<string, ClaudeStyleHook>>,
): ClaudeStyleHook | null {
  return Object.entries(hooks).find(([name]) => name === event)?.[1] ?? null;
}

function pickTurnFailureMessage(payload: ClaudeStyleHookPayload): string | undefined {
  return [payload.last_assistant_message, payload.error_details, payload.error].find(
    (text) => text !== undefined && text.trim() !== '',
  );
}
