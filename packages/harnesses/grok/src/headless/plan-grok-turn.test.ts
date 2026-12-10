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

test("it plans a resumed turn with the session's schema, the entry's args and env, and the owner's home the spawn read", () => {
  const plan = planGrokTurn(
    {
      cwd: '/work/widgets',
      prompt: 'keep going',
      resume: toAgentSessionID('019a5b3c-7d1e-7f20-8a4b-2c6d8e0f1a3b'),
      outputSchema: { type: 'object', properties: { fixed: { type: 'boolean' } } },
      sessionDirectory: '/home/guest/.atc/guest/sessions/s-1',
      agentHome: '/home/guest/.grok',
    },
    {
      grokBin: '/opt/grok/bin/grok',
      args: ['--sandbox', 'read-only', '--disallowed-tools', 'run_terminal_cmd', '--no-leader'],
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
      '--sandbox',
      'read-only',
      '--disallowed-tools',
      'run_terminal_cmd',
      '-p',
      '--output-format',
      'streaming-messages-json',
      '-r',
      '019a5b3c-7d1e-7f20-8a4b-2c6d8e0f1a3b',
      '--json-schema',
      '{"type":"object","properties":{"fixed":{"type":"boolean"}}}',
    ],
    env: {
      NOTES_VAULT: 'desk/notes-key',
      GROK_HOME: '/home/guest/.atc/guest/sessions/s-1/grok-home',
    },
    stdin: 'keep going',
  });
});

test.each([
  ['a relative', 'grok-profile', '/work/widgets/grok-profile'],
  ['an absolute', '/srv/grok-profile', '/srv/grok-profile'],
])(
  "it links the owner's home from %s GROK_HOME in the entry's env, as the terminal reads it",
  (_kind, entryHome, ownerHome) => {
    const plan = planGrokTurn(
      { cwd: '/work/widgets', prompt: 'keep going', sessionDirectory: '/state/sessions/s-1' },
      { grokBin: 'grok', args: [], env: { GROK_HOME: entryHome }, localHome: '/home/dev/.grok' },
    );

    expect(plan).toStrictEqual({
      bin: 'sh',
      args: [
        '-c',
        GROK_HOME_LAUNCH_SCRIPT,
        'sh',
        '/state/sessions/s-1/grok-home',
        ownerHome,
        'grok',
        '-p',
        '--output-format',
        'streaming-messages-json',
      ],
      env: { GROK_HOME: '/state/sessions/s-1/grok-home' },
      stdin: 'keep going',
    });
  },
);

test('it refuses a turn whose session has no folder on its host', () => {
  expect(() =>
    planGrokTurn(
      { cwd: '/work/widgets', prompt: 'keep going' },
      { grokBin: 'grok', args: [], env: {}, localHome: '/home/dev/.grok' },
    ),
  ).toThrow(expect.objectContaining({ code: 'unsupported_operation' }));
});
