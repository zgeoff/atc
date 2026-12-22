import { expect, test } from 'bun:test';
import { toAgentSessionID } from '@atcx/contract';
import { buildSpawnModeArgs } from './build-spawn-mode-args';

test('it passes the mode the settings set to a launch that resumes a session', () => {
  const args = buildSpawnModeArgs({ prompt: '', resume: toAgentSessionID('a-1') }, [], {
    permissions: { defaultMode: 'plan' },
  });

  expect(args).toStrictEqual(['--permission-mode', 'plan']);
});

test('it passes no mode to a fresh launch', () => {
  const args = buildSpawnModeArgs({ prompt: '', resume: false }, [], {
    permissions: { defaultMode: 'plan' },
  });

  expect(args).toStrictEqual([]);
});

test('it leaves the mode to the typed one when a resume has one', () => {
  const args = buildSpawnModeArgs(
    { prompt: '', resume: toAgentSessionID('a-1'), permissionMode: 'plan' },
    [],
    { permissions: { defaultMode: 'acceptEdits' } },
  );

  expect(args).toStrictEqual([]);
});
