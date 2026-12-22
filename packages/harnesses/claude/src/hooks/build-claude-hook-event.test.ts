import { expect, test } from 'bun:test';
import { toAgentSessionID, toSessionID } from '@atcx/contract';
import { buildClaudeHookEvent } from './build-claude-hook-event';

test('it starts the session with the transcript as its name source and transcript', () => {
  expect(
    buildClaudeHookEvent({
      atcId: toSessionID('s1'),
      event: 'SessionStart',
      payload: { session_id: 'c-1', transcript_path: '/t/c-1.jsonl' },
    }),
  ).toStrictEqual({
    kind: 'started',
    agentSessionID: toAgentSessionID('c-1'),
    nameSource: '/t/c-1.jsonl',
    transcriptSource: '/t/c-1.jsonl',
  });
});

test('it maps a non-object hook payload to a bare event instead of throwing', () => {
  expect(
    buildClaudeHookEvent({
      atcId: toSessionID('s1'),
      event: 'Stop',
      payload: 'garbage',
    }),
  ).toStrictEqual({ kind: 'done' });
});

test('it treats wrong-typed hook payload fields as absent instead of throwing', () => {
  expect(
    buildClaudeHookEvent({
      atcId: toSessionID('s1'),
      event: 'Stop',
      payload: { session_id: 42, transcript_path: null, last_assistant_message: ['pong'] },
    }),
  ).toStrictEqual({ kind: 'done' });
});

test('it carries the whole last assistant message of a finished turn as its result', () => {
  expect(
    buildClaudeHookEvent({
      atcId: toSessionID('s1'),
      event: 'Stop',
      payload: { session_id: 'c-1', last_assistant_message: 'x'.repeat(700) },
    }),
  ).toStrictEqual({
    kind: 'done',
    agentSessionID: toAgentSessionID('c-1'),
    detail: `${'x'.repeat(599)}…`,
    result: 'x'.repeat(700),
  });
});

test('it blocks on a permission prompt notification as waiting for a permission', () => {
  expect(
    buildClaudeHookEvent({
      atcId: toSessionID('s1'),
      event: 'Notification',
      payload: {
        session_id: 'c-1',
        message: 'Claude needs your permission to use Bash',
        notification_type: 'permission_prompt',
      },
    }),
  ).toStrictEqual({
    kind: 'blocked',
    agentSessionID: toAgentSessionID('c-1'),
    blocked: { kind: 'permission' },
    message: 'Claude needs your permission to use Bash',
    detail: 'Claude needs your permission to use Bash',
  });
});

test('it sets no state on a notification of another type', () => {
  expect(
    buildClaudeHookEvent({
      atcId: toSessionID('s1'),
      event: 'Notification',
      payload: {
        session_id: 'c-1',
        message: 'Agent finished',
        notification_type: 'agent_completed',
      },
    }),
  ).toStrictEqual({ kind: 'heartbeat', agentSessionID: toAgentSessionID('c-1') });
});

test('it reads an idle notification as a heartbeat that marks the agent idle', () => {
  expect(
    buildClaudeHookEvent({
      atcId: toSessionID('s1'),
      event: 'Notification',
      payload: {
        session_id: 'c-1',
        message: 'Claude is waiting for your input',
        notification_type: 'idle_prompt',
      },
    }),
  ).toStrictEqual({ kind: 'heartbeat', agentSessionID: toAgentSessionID('c-1'), idle: true });
});

test('it previews a submitted prompt with the transcript as its sources', () => {
  expect(
    buildClaudeHookEvent({
      atcId: toSessionID('s1'),
      event: 'UserPromptSubmit',
      payload: { session_id: 'c-1', transcript_path: '/t/c-1.jsonl', prompt: 'fix the build' },
    }),
  ).toStrictEqual({
    kind: 'working',
    agentSessionID: toAgentSessionID('c-1'),
    nameSource: '/t/c-1.jsonl',
    transcriptSource: '/t/c-1.jsonl',
    message: 'fix the build',
    detail: 'fix the build',
  });
});

test('it ends the session without its sources', () => {
  expect(
    buildClaudeHookEvent({
      atcId: toSessionID('s1'),
      event: 'SessionEnd',
      payload: { session_id: 'c-1', transcript_path: '/t/c-1.jsonl' },
    }),
  ).toStrictEqual({ kind: 'ended', agentSessionID: toAgentSessionID('c-1') });
});

test('it reads an event the settings file does not register as a heartbeat', () => {
  expect(
    buildClaudeHookEvent({
      atcId: toSessionID('s1'),
      event: 'PreToolUse',
      payload: { session_id: 'c-1' },
    }),
  ).toStrictEqual({ kind: 'heartbeat', agentSessionID: toAgentSessionID('c-1') });
});

test('it reports a turn that ends in an API error as an error, with the error text', () => {
  expect(
    buildClaudeHookEvent({
      atcId: toSessionID('s1'),
      event: 'StopFailure',
      payload: {
        session_id: 'c-1',
        error: 'rate_limit',
        error_details: '429 Too Many Requests',
        last_assistant_message: "API Error: You've hit your weekly limit",
      },
    }),
  ).toStrictEqual({
    kind: 'error',
    agentSessionID: toAgentSessionID('c-1'),
    message: "API Error: You've hit your weekly limit",
    detail: "API Error: You've hit your weekly limit",
  });
});

test('it falls back to the error type when a failed turn carries no text', () => {
  expect(
    buildClaudeHookEvent({
      atcId: toSessionID('s1'),
      event: 'StopFailure',
      payload: { session_id: 'c-1', error: 'server_error' },
    }),
  ).toStrictEqual({
    kind: 'error',
    agentSessionID: toAgentSessionID('c-1'),
    message: 'server_error',
    detail: 'server_error',
  });
});

test.each(['startup', 'clear'])('it marks a conversation that a %s begins as new', (source) => {
  const event = buildClaudeHookEvent({
    atcId: toSessionID('s1'),
    event: 'SessionStart',
    payload: { session_id: 'c-1', source },
  });

  expect(event.isNewConversation).toBeTrue();
});

test.each(['resume', 'fork', 'compact'])(
  'it leaves a conversation that a %s continues unmarked',
  (source) => {
    const event = buildClaudeHookEvent({
      atcId: toSessionID('s1'),
      event: 'SessionStart',
      payload: { session_id: 'c-1', source },
    });

    expect(event.isNewConversation).toBeUndefined();
  },
);
