import { expect, test } from 'bun:test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildMockTurnRequest } from '@atc/plugin-api/test-utils/build-mock-turn-request';
import { toAgentSessionID } from '@atcx/contract';
import { createTempDir } from '@zgeoff/testing/fs';
import { planClaudeTurn } from './plan-claude-turn';

test('it plans a first turn as claude -p with a stream-json stream, the prompt on stdin, the default tools, and the atc-bridge mod', () => {
  const plan = planClaudeTurn(
    buildMockTurnRequest({
      cwd: '/work/widgets',
      directory: '/state/sessions/s1',
      prompt: 'Fix the failing parser test.',
    }),
    {
      claudeBin: 'claude',
      permissionMode: 'auto',
      settings: '/state/hook-settings-claude.json',
      pluginDir: '/state/atc-bridge',
      pluginDirs: [],
    },
  );

  expect(plan).toStrictEqual({
    bin: 'claude',
    args: [
      '-p',
      '--output-format',
      'stream-json',
      '--verbose',
      '--permission-mode',
      'auto',
      '--settings',
      '/state/hook-settings-claude.json',
      '--tools',
      'default',
      '--plugin-dir',
      '/state/atc-bridge',
    ],
    env: {},
    stdin: 'Fix the failing parser test.',
    files: {},
  });
});

test("it plans a resumed turn with the session's schema, tools, model, effort and plugin folders", () => {
  const plan = planClaudeTurn(
    buildMockTurnRequest({
      cwd: '/work/widgets',
      directory: '/state/sessions/s1',
      prompt: 'keep going',
      resume: toAgentSessionID('0d6f2c4e-7a1b-4c3d-9e8f-1a2b3c4d5e6f'),
      outputSchema: { type: 'object', properties: { fixed: { type: 'boolean' } } },
      tools: ['Read', 'Edit', 'Bash'],
      model: 'opus',
      effort: 'high',
      pluginDirs: ['/srv/plugins/extra', '/opt/plugins/shared'],
    }),
    {
      claudeBin: '/opt/claude/bin/claude',
      permissionMode: 'bypassPermissions',
      settings: '/state/hook-settings-claude.json',
      pluginDir: '/state/atc-bridge',
      pluginDirs: ['/opt/plugins/shared'],
    },
  );

  expect(plan.args).toStrictEqual([
    '-p',
    '--output-format',
    'stream-json',
    '--verbose',
    '--resume',
    '0d6f2c4e-7a1b-4c3d-9e8f-1a2b3c4d5e6f',
    '--json-schema',
    '{"type":"object","properties":{"fixed":{"type":"boolean"}}}',
    '--model',
    'opus',
    '--effort',
    'high',
    '--permission-mode',
    'bypassPermissions',
    '--settings',
    '/state/hook-settings-claude.json',
    '--tools',
    'Read,Edit,Bash',
    '--plugin-dir',
    '/state/atc-bridge',
    '--plugin-dir',
    '/opt/plugins/shared',
    '--plugin-dir',
    '/srv/plugins/extra',
  ]);
});

test("it plans a turn with the entry's tools when the session sets none", () => {
  const plan = planClaudeTurn(
    buildMockTurnRequest({ cwd: '/work/widgets', directory: '/state/sessions/s1', prompt: 'go' }),
    {
      claudeBin: 'claude',
      permissionMode: 'auto',
      settings: '/state/hook-settings-claude.json',
      pluginDir: '/state/atc-bridge',
      pluginDirs: [],
      tools: ['Read'],
    },
  );

  expect(plan.args).toIncludeAllMembers(['--tools', 'Read']);
});

test("it plans a turn with the session's tools over the entry's", () => {
  const plan = planClaudeTurn(
    buildMockTurnRequest({
      cwd: '/work/widgets',
      directory: '/state/sessions/s1',
      prompt: 'go',
      tools: [],
    }),
    {
      claudeBin: 'claude',
      permissionMode: 'auto',
      settings: '/state/hook-settings-claude.json',
      pluginDir: '/state/atc-bridge',
      pluginDirs: [],
      tools: ['Read'],
    },
  );

  expect(
    plan.args.slice(plan.args.indexOf('--tools'), plan.args.indexOf('--tools') + 2),
  ).toStrictEqual(['--tools', '']);
});

test('it leaves out a permission mode Claude does not take', () => {
  const plan = planClaudeTurn(
    buildMockTurnRequest({ cwd: '/work/widgets', directory: '/state/sessions/s1', prompt: 'go' }),
    {
      claudeBin: 'claude',
      permissionMode: 'yolo',
      settings: '/state/hook-settings-claude.json',
      pluginDir: '/state/atc-bridge',
      pluginDirs: [],
    },
  );

  expect(plan.args).not.toContain('--permission-mode');
});

test("it plans a turn with the session's permission mode over the entry's, and its skills copied into a plugin folder of their own", () => {
  const skill = join(createTempDir('atc-claude-turn-skill-').path, 'release-notes');

  mkdirSync(skill);
  writeFileSync(join(skill, 'SKILL.md'), 'Write the notes.\n');

  const plan = planClaudeTurn(
    buildMockTurnRequest({
      cwd: '/work/widgets',
      directory: '/state/sessions/s1',
      prompt: 'go',
      permissionMode: 'acceptEdits',
      skills: [skill],
    }),
    {
      claudeBin: 'claude',
      permissionMode: 'bypassPermissions',
      settings: '/state/hook-settings-claude.json',
      pluginDir: '/state/atc-bridge',
      pluginDirs: [],
    },
  );

  expect({ args: plan.args, files: plan.files }).toStrictEqual({
    args: [
      '-p',
      '--output-format',
      'stream-json',
      '--verbose',
      '--permission-mode',
      'acceptEdits',
      '--settings',
      '/state/hook-settings-claude.json',
      '--tools',
      'default',
      '--plugin-dir',
      '/state/atc-bridge',
      '--plugin-dir',
      '/state/sessions/s1/atc-skills',
    ],
    files: { 'atc-skills/skills/release-notes/SKILL.md': Buffer.from('Write the notes.\n') },
  });
});
