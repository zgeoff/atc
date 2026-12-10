import { expect, test } from 'bun:test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildMockTurnRequest } from '@atc/plugin-api/test-utils/build-mock-turn-request';
import { toAgentSessionID } from '@atcx/contract';
import { createTempDir } from '@zgeoff/testing/fs';
import { planCodexTurn } from './plan-codex-turn';

test('it plans a first turn as codex exec with a JSON stream, the prompt on stdin, and a home of the session its own', () => {
  const plan = planCodexTurn(
    buildMockTurnRequest({
      cwd: '/work/widgets',
      directory: '/state/sessions/s1',
      prompt: 'Fix the parser test.',
    }),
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
      '/state/sessions/s1/atc-skills/skills',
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
    buildMockTurnRequest({
      cwd: '/work/widgets',
      directory: '/state/sessions/s1',
      prompt: 'keep going',
      resume: toAgentSessionID('0c1d2e3f-4a5b-4c6d-8e9f-a0b1c2d3e4f5'),
      outputSchema: schema,
      model: 'gpt-5.5-codex',
    }),
    {
      codexBin: '/opt/codex/bin/codex',
      args: [],
      env: {},
      model: 'gpt-5.4',
      sandbox: 'workspace-write',
      isSandboxBypassed: false,
    },
  );

  expect({ args: plan.args.slice(5), files: plan.files }).toStrictEqual({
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
    buildMockTurnRequest({ cwd: '/work/widgets', directory: '/state/sessions/s1', prompt: 'go' }),
    {
      codexBin: 'codex',
      args: [],
      env: {},
      model: 'gpt-5.4',
      sandbox: 'read-only',
      isSandboxBypassed: true,
    },
  );

  expect(plan.args.slice(5)).toStrictEqual([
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

test("it plans a turn with the session's effort and its default permission mode over the entry's bypass, and copies its skills", () => {
  const skill = join(createTempDir('atc-codex-turn-skill-').path, 'release-notes');

  mkdirSync(skill);
  writeFileSync(join(skill, 'SKILL.md'), 'Write the notes.\n');

  const plan = planCodexTurn(
    buildMockTurnRequest({
      cwd: '/work/widgets',
      directory: '/state/sessions/s1',
      prompt: 'go',
      effort: 'high',
      permissionMode: 'default',
      skills: [skill],
    }),
    {
      codexBin: 'codex',
      args: [],
      env: {},
      model: null,
      sandbox: null,
      isSandboxBypassed: true,
    },
  );

  expect({ args: plan.args.slice(5), files: plan.files }).toStrictEqual({
    args: [
      'codex',
      'exec',
      '--json',
      '--skip-git-repo-check',
      '-c',
      'model_reasoning_effort="high"',
      '-',
    ],
    files: { 'atc-skills/skills/release-notes/SKILL.md': Buffer.from('Write the notes.\n') },
  });
});
