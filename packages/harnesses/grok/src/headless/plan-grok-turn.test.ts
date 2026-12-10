import { expect, test } from 'bun:test';
import { toAgentSessionID } from '@atcx/contract';
import { GROK_HOME_LAUNCH_SCRIPT } from './grok-home-launch-script';
import { planGrokTurn } from './plan-grok-turn';

test("it plans a first turn as grok -p with a streaming-messages-json stream, the prompt on stdin, in the session's own Grok home", () => {
  const plan = planGrokTurn(
    {
      cwd: '/work/widgets',
      prompt: 'Fix the failing parser test.',
      sessionDirectory: '/state/sessions/s-1',
    },
    { grokBin: 'grok', args: [], env: {}, localHome: '/home/dev/.grok' },
  );

  expect(plan).toStrictEqual({
    bin: 'sh',
    args: [
      '-c',
      GROK_HOME_LAUNCH_SCRIPT,
      'sh',
      '/state/sessions/s-1/grok-home',
      '/home/dev/.grok',
      'grok',
      '-p',
      '--output-format',
      'streaming-messages-json',
    ],
    env: { GROK_HOME: '/state/sessions/s-1/grok-home' },
    stdin: 'Fix the failing parser test.',
  });
});

test("it plans a resumed turn with the session's schema, model and tools, the entry's permission mode and env, and the owner's home the spawn read", () => {
  const plan = planGrokTurn(
    {
      cwd: '/work/widgets',
      prompt: 'keep going',
      resume: toAgentSessionID('019a5b3c-7d1e-7f20-8a4b-2c6d8e0f1a3b'),
      outputSchema: { type: 'object', properties: { fixed: { type: 'boolean' } } },
      model: 'grok-4.6',
      tools: ['read_file', 'run_terminal_cmd'],
      sessionDirectory: '/home/guest/.atc/guest/sessions/s-1',
      agentHome: '/home/guest/.grok',
    },
    {
      grokBin: '/opt/grok/bin/grok',
      args: ['--permission-mode', 'acceptEdits', '-m', 'grok-code-fast'],
      env: { NOTES_VAULT: 'desk/notes-key' },
      localHome: '/home/dev/.grok',
    },
  );

  expect(plan).toStrictEqual({
    bin: 'sh',
    args: [
      '-c',
      GROK_HOME_LAUNCH_SCRIPT,
      'sh',
      '/home/guest/.atc/guest/sessions/s-1/grok-home',
      '/home/guest/.grok',
      '/opt/grok/bin/grok',
      '-p',
      '--output-format',
      'streaming-messages-json',
      '-r',
      '019a5b3c-7d1e-7f20-8a4b-2c6d8e0f1a3b',
      '--json-schema',
      '{"type":"object","properties":{"fixed":{"type":"boolean"}}}',
      '-m',
      'grok-4.6',
      '--permission-mode',
      'acceptEdits',
      '--tools',
      'read_file,run_terminal_cmd',
    ],
    env: {
      NOTES_VAULT: 'desk/notes-key',
      GROK_HOME: '/home/guest/.atc/guest/sessions/s-1/grok-home',
    },
    stdin: 'keep going',
  });
});

test('it refuses a turn whose session has no folder on its host', () => {
  expect(() =>
    planGrokTurn(
      { cwd: '/work/widgets', prompt: 'keep going' },
      { grokBin: 'grok', args: [], env: {}, localHome: '/home/dev/.grok' },
    ),
  ).toThrow(expect.objectContaining({ code: 'unsupported_operation' }));
});
