import { expect, test } from 'bun:test';
import { toAgentSessionID } from '@atcx/contract';
import { planCodexTurn } from './plan-codex-turn';

test('it plans a first turn as codex exec with a JSON stream, the prompt on stdin, and a home of the session its own', () => {
  const plan = planCodexTurn(
    { cwd: '/work/widgets', directory: '/state/sessions/s1', prompt: 'Fix the parser test.' },
    {
      codexBin: 'codex',
      args: [],
      env: { OPENAI_BASE_URL: 'https://proxy.example.test' },
      model: null,
      sandbox: null,
      isSandboxBypassed: false,
    },
  );

  expect(plan).toStrictEqual({
    bin: 'sh',
    args: [
      '-c',
      expect.any(String),
      'sh',
      '/state/sessions/s1/codex-session-home',
      'codex',
      'exec',
      '--json',
      '--skip-git-repo-check',
      '-',
    ],
    env: { OPENAI_BASE_URL: 'https://proxy.example.test' },
    stdin: 'Fix the parser test.',
    files: {},
  });
});

test("it plans a resumed turn with the thread, the schema file, the spawn's model and the entry's sandbox as a config override", () => {
  const schema = { type: 'object', properties: { fixed: { type: 'boolean' } } };

  const plan = planCodexTurn(
    {
      cwd: '/work/widgets',
      directory: '/state/sessions/s1',
      prompt: 'keep going',
      resume: toAgentSessionID('0c1d2e3f-4a5b-4c6d-8e9f-a0b1c2d3e4f5'),
      outputSchema: schema,
      model: 'gpt-5.5-codex',
    },
    {
      codexBin: '/opt/codex/bin/codex',
      args: [],
      env: {},
      model: 'gpt-5.4',
      sandbox: 'workspace-write',
      isSandboxBypassed: false,
    },
  );

  expect({ args: plan.args.slice(4), files: plan.files }).toStrictEqual({
    args: [
      '/opt/codex/bin/codex',
      'exec',
      'resume',
      '--json',
      '--skip-git-repo-check',
      '-c',
      'sandbox_mode="workspace-write"',
      '-m',
      'gpt-5.5-codex',
      '--output-schema',
      '/state/sessions/s1/codex-output-schema.json',
      '0c1d2e3f-4a5b-4c6d-8e9f-a0b1c2d3e4f5',
      '-',
    ],
    files: { 'codex-output-schema.json': JSON.stringify(schema) },
  });
});

test("it plans a turn with the entry's model and its bypass of approvals and the sandbox", () => {
  const plan = planCodexTurn(
    { cwd: '/work/widgets', directory: '/state/sessions/s1', prompt: 'go' },
    {
      codexBin: 'codex',
      args: [],
      env: {},
      model: 'gpt-5.4',
      sandbox: 'read-only',
      isSandboxBypassed: true,
    },
  );

  expect(plan.args.slice(4)).toStrictEqual([
    'codex',
    'exec',
    '--json',
    '--skip-git-repo-check',
    '--dangerously-bypass-approvals-and-sandbox',
    '-m',
    'gpt-5.4',
    '-',
  ]);
});
