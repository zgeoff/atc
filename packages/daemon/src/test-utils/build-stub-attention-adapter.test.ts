import { expect, test } from 'bun:test';
import { buildHostFiles } from '@atc/plugin-api';
import { runLocalCommand } from '@atc/plugin-api/test-utils/run-local-command';
import { toAgentSessionID, toSessionID } from '@atcx/contract';
import { buildStubAttentionAdapter } from './build-stub-attention-adapter';

test('it builds an adapter whose sessions take messages and resume with claude', () => {
  const adapter = buildStubAttentionAdapter();

  expect(adapter.id).toBe('claude');
  expect(adapter.takesMessages).toBe(true);

  expect(adapter.planResumeCommand('/nonexistent', toAgentSessionID('c-1'), [])).toBe(
    'claude --resume',
  );
});

test('it reads a notification hook as needing input', () => {
  expect(
    buildStubAttentionAdapter().planHookEvents(
      {
        atcId: toSessionID('s-1'),
        event: 'Notification',
        payload: { session_id: 'c-1', message: 'hi' },
      },
      undefined,
      { files: buildHostFiles(runLocalCommand, 'host-1'), agentHome: null },
    ),
  ).toStrictEqual({ events: [{ kind: 'blocked' }] });
});

test.each(['UserPromptSubmit', 'Stop'])('it reads a %s hook as a submitted prompt', (event) => {
  expect(
    buildStubAttentionAdapter().planHookEvents(
      {
        atcId: toSessionID('s-1'),
        event,
        payload: { session_id: 'c-1' },
      },
      undefined,
      { files: buildHostFiles(runLocalCommand, 'host-1'), agentHome: null },
    ),
  ).toStrictEqual({ events: [{ kind: 'working' }] });
});

test('it reads a SessionStart hook as a start on the conversation the hook names', () => {
  expect(
    buildStubAttentionAdapter().planHookEvents(
      {
        atcId: toSessionID('s-1'),
        event: 'SessionStart',
        payload: { session_id: 'c-1' },
      },
      undefined,
      { files: buildHostFiles(runLocalCommand, 'host-1'), agentHome: null },
    ),
  ).toStrictEqual({ events: [{ kind: 'started', agentSessionID: toAgentSessionID('c-1') }] });
});

test('it applies overrides on top of the defaults', () => {
  expect(buildStubAttentionAdapter({ takesMessages: false }).takesMessages).toBeFalse();
});
