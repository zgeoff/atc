import { expect, test } from 'bun:test';
import { mkdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseConfig } from '@atc/config';
import { getAgentEntry } from '@atc/config/test-utils/get-agent-entry';
import { buildAgentEnvFilePath, buildHostFiles } from '@atc/plugin-api';
import { buildMockTurnRequest } from '@atc/plugin-api/test-utils/build-mock-turn-request';
import { runLocalCommand } from '@atc/plugin-api/test-utils/run-local-command';
import { toAgentSessionID, toSessionID } from '@atcx/contract';
import { createStubBin } from '@zgeoff/testing/bin';
import { createTempDir } from '@zgeoff/testing/fs';
import invariant from 'tiny-invariant';
import { createGrokAdapter } from './create-grok-adapter';
import { GROK_PLUGIN } from './grok-plugin';
import { GROK_HOME_LAUNCH_SCRIPT } from './headless/grok-home-launch-script';

function setupTest() {
  const temporaryDirectory = createTempDir('atc-grok-home-');

  return { directory: temporaryDirectory.path };
}

test('it plans a new spawn without resume or -p and appends --no-leader', () => {
  const plan = createGrokAdapter(getAgentEntry(parseConfig([GROK_PLUGIN], {}), 'grok')).planSpawn({
    prompt: 'fix the bug',
    resume: false,
  });

  expect(plan).toStrictEqual({
    bin: 'grok',
    args: ['--no-leader', 'fix the bug'],
  });
});

test("it plans a spawn with the entry's env", () => {
  const config = parseConfig([GROK_PLUGIN], {
    agents: { grok: { env: { NOTES_VAULT: 'desk/notes-key' } } },
  });

  const plan = createGrokAdapter(getAgentEntry(config, 'grok')).planSpawn({
    prompt: '',
    resume: false,
  });

  expect(plan).toStrictEqual({
    bin: 'grok',
    args: ['--no-leader'],
    env: { NOTES_VAULT: 'desk/notes-key' },
  });
});

test('it plans adopt without --resume', () => {
  const plan = createGrokAdapter(getAgentEntry(parseConfig([GROK_PLUGIN], {}), 'grok')).planSpawn({
    prompt: '',
    resume: true,
  });

  expect(plan.args).toStrictEqual(['--no-leader']);
});

test('it plans restore with --resume after --no-leader', () => {
  const plan = createGrokAdapter(getAgentEntry(parseConfig([GROK_PLUGIN], {}), 'grok')).planSpawn({
    prompt: '',
    resume: toAgentSessionID('01a0148d-f30c-7091-9bbf-548c4a7ed49e'),
  });

  expect(plan.args).toStrictEqual([
    '--no-leader',
    '--resume',
    '01a0148d-f30c-7091-9bbf-548c4a7ed49e',
  ]);
});

test('it drops a user --leader from the configured arguments and still appends --no-leader', () => {
  const config = parseConfig([GROK_PLUGIN], {
    agents: { grok: { args: ['--leader', '--yolo'] } },
  });

  const plan = createGrokAdapter(getAgentEntry(config, 'grok')).planSpawn({
    prompt: '',
    resume: false,
  });

  expect(plan.args).toStrictEqual(['--yolo', '--no-leader']);
});

test('it yanks a captured id as grok --resume', () => {
  const adapter = createGrokAdapter(getAgentEntry(parseConfig([GROK_PLUGIN], {}), 'grok'));

  expect(adapter.planResumeCommand("/tmp/o'reilly", toAgentSessionID('sess-9'))).toBe(
    String.raw`cd '/tmp/o'\''reilly' && grok --resume sess-9`,
  );
});

test('it yanks an uncaptured session as plain grok', () => {
  const adapter = createGrokAdapter(getAgentEntry(parseConfig([GROK_PLUGIN], {}), 'grok'));

  expect(adapter.planResumeCommand('/tmp/proj', undefined)).toBe("cd '/tmp/proj' && grok");
});

test('it plans hook events from the state the previous line left, naming sessions in its own home', () => {
  const ctx = setupTest();

  const adapter = createGrokAdapter(
    getAgentEntry(parseConfig([GROK_PLUGIN], {}), 'grok'),
    ctx.directory,
  );

  const plan = adapter.planHookEvents(
    {
      atcId: toSessionID('s1'),
      event: 'Stop',
      payload: { sessionId: 'g1', cwd: '/tmp', reason: 'end_turn' },
    },
    { lastKind: 'working', latestPromptID: 'p1' },
    { files: buildHostFiles(runLocalCommand, 'host-1'), agentHome: null },
  );

  expect(plan).toStrictEqual({
    events: [
      {
        kind: 'done',
        agentSessionID: toAgentSessionID('g1'),
        nameSource: join(ctx.directory, 'sessions', '%2Ftmp', 'g1', 'summary.json'),
      },
    ],
    next: { lastKind: 'done', latestPromptID: 'p1' },
  });
});

test('it plans the name source under the home of the session host', () => {
  const ctx = setupTest();

  const adapter = createGrokAdapter(
    getAgentEntry(parseConfig([GROK_PLUGIN], {}), 'grok'),
    ctx.directory,
  );

  const plan = adapter.planHookEvents(
    {
      atcId: toSessionID('s1'),
      event: 'Stop',
      payload: { sessionId: 'g1', cwd: '/work', reason: 'end_turn' },
    },
    { lastKind: 'working', latestPromptID: 'p1' },
    { files: buildHostFiles(runLocalCommand, 'host-1'), agentHome: '/home/runner/.grok' },
  );

  expect(plan.events).toStrictEqual([
    {
      kind: 'done',
      agentSessionID: toAgentSessionID('g1'),
      nameSource: '/home/runner/.grok/sessions/%2Fwork/g1/summary.json',
    },
  ]);
});

test('it keeps its home where GROK_HOME names, or else in .grok under the user home', () => {
  const adapter = createGrokAdapter(getAgentEntry(parseConfig([GROK_PLUGIN], {}), 'grok'));

  expect(adapter.agentHomeLocation).toStrictEqual({ env: 'GROK_HOME', folder: '.grok' });
});

test('it loads a name from the summary of a session in its own home', async () => {
  const ctx = setupTest();
  const file = join(ctx.directory, 'summary.json');

  writeFileSync(file, JSON.stringify({ generated_title: 'auto title' }));

  const update = await createGrokAdapter(
    getAgentEntry(parseConfig([GROK_PLUGIN], {}), 'grok'),
    ctx.directory,
  ).loadName(file, 'auto', {
    files: buildHostFiles(runLocalCommand, 'host-1'),
    agentHome: null,
  });

  expect(update).toStrictEqual({ name: 'auto title' });
});

test('it resumes when a session id was captured', () => {
  const adapter = createGrokAdapter(getAgentEntry(parseConfig([GROK_PLUGIN], {}), 'grok'));

  expect(adapter.canResume({ agentSessionID: toAgentSessionID('g1') })).toBeTrue();
});

test('it resumes a captured session whose summary path is missing', () => {
  const adapter = createGrokAdapter(getAgentEntry(parseConfig([GROK_PLUGIN], {}), 'grok'));

  expect(
    adapter.canResume({
      agentSessionID: toAgentSessionID('g1'),
      transcriptSource: '/missing/summary.json',
    }),
  ).toBeTrue();
});

test('it does not resume a session with no captured id', () => {
  const adapter = createGrokAdapter(getAgentEntry(parseConfig([GROK_PLUGIN], {}), 'grok'));

  expect(adapter.canResume({})).toBeFalse();
});

test("it builds a grok resume command that runs grok with the entry's env", async () => {
  const ctx = setupTest();
  const binDir = join(ctx.directory, 'bin');

  createStubBin(binDir, 'grok', { script: '#!/bin/sh\nprintf "%s %s" "$NOTES_VAULT" "$*"\n' });

  const config = parseConfig([GROK_PLUGIN], {
    agents: { grok: { env: { NOTES_VAULT: "desk/it's-key" } } },
  });

  const adapter = createGrokAdapter(
    getAgentEntry(config, 'grok'),
    null,
    join(ctx.directory, 'state'),
  );

  const command = adapter.planResumeCommand(ctx.directory, toAgentSessionID('g-1'));

  invariant(command !== null, 'the adapter builds no resume command');

  const result = await runLocalCommand({
    argv: ['env', `PATH=${binDir}:${process.env['PATH'] ?? ''}`, 'sh', '-c', command],
    cwd: ctx.directory,
  });

  expect({
    exitCode: result.exitCode,
    stdout: result.stdout,
    commandHoldsValue: command.includes('desk/'),
  }).toStrictEqual({ exitCode: 0, stdout: "desk/it's-key --resume g-1", commandHoldsValue: false });
});

test("it keeps a grok entry's env file readable by its owner alone", () => {
  const ctx = setupTest();

  const config = parseConfig([GROK_PLUGIN], {
    agents: { grok: { env: { NOTES_VAULT: 'desk/notes-key' } } },
  });

  const adapter = createGrokAdapter(
    getAgentEntry(config, 'grok'),
    null,
    join(ctx.directory, 'state'),
  );

  adapter.planResumeCommand(ctx.directory, undefined);

  const file = buildAgentEnvFilePath(join(ctx.directory, 'state'), 'grok');

  expect(statSync(file).mode & 0o777).toBe(0o600);
});

test('it refuses inbox messages', () => {
  const adapter = createGrokAdapter(getAgentEntry(parseConfig([GROK_PLUGIN], {}), 'grok'));

  expect(adapter.takesMessages).toBeFalse();
});

test("it advertises a model, effort, tools, skills and every permission mode, with the entry's own as defaults", () => {
  const config = parseConfig([GROK_PLUGIN], {
    agents: { grok: { model: 'grok-code-fast', effort: 'max', permissionMode: 'acceptEdits' } },
  });

  const adapter = createGrokAdapter(getAgentEntry(config, 'grok'));

  expect(adapter.profile.spawnOptions).toStrictEqual({
    model: {
      supported: true,
      values: null,
      examples: [],
      default: 'grok-code-fast',
      backendEffect: 'applied',
      note: expect.any(String),
    },
    effort: {
      supported: true,
      values: ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'],
      examples: [],
      default: 'max',
      backendEffect: 'applied',
      note: expect.any(String),
    },
    tools: {
      supported: true,
      values: null,
      examples: [
        { value: 'read_file', resolvesTo: null },
        { value: 'search_replace', resolvesTo: null },
        { value: 'run_terminal_cmd', resolvesTo: null },
      ],
      default: null,
      backendEffect: 'applied',
      note: expect.any(String),
    },
    skills: {
      supported: true,
      values: null,
      examples: [],
      default: null,
      backendEffect: 'applied',
      note: expect.any(String),
    },
    permissionMode: {
      supported: true,
      values: ['default', 'acceptEdits', 'plan', 'auto', 'dontAsk', 'bypassPermissions'],
      examples: [],
      default: 'acceptEdits',
      backendEffect: 'applied',
      note: expect.any(String),
    },
  });
});

test("it plans a terminal spawn with the session's model, effort, tools and permission mode in place of the entry's", () => {
  const config = parseConfig([GROK_PLUGIN], {
    agents: { grok: { args: ['-m', 'grok-4', '--permission-mode', 'plan', '--effort', 'low'] } },
  });

  const plan = createGrokAdapter(getAgentEntry(config, 'grok')).planSpawn({
    prompt: 'fix the bug',
    resume: false,
    model: 'grok-code-fast',
    effort: 'high',
    tools: ['read_file', 'search_replace'],
    permissionMode: 'acceptEdits',
  });

  expect(plan).toStrictEqual({
    bin: 'grok',
    args: [
      '-m',
      'grok-code-fast',
      '--reasoning-effort',
      'high',
      '--tools',
      'read_file,search_replace',
      '--permission-mode',
      'acceptEdits',
      '--no-leader',
      'fix the bug',
    ],
  });
});

test.each(['--yolo', '--always-approve'])(
  "it plans a terminal spawn with the session's permission mode in place of the entry's %s, which Grok would let win",
  (flag) => {
    const config = parseConfig([GROK_PLUGIN], { agents: { grok: { args: [flag, '--debug'] } } });

    const plan = createGrokAdapter(getAgentEntry(config, 'grok')).planSpawn({
      prompt: '',
      resume: false,
      permissionMode: 'auto',
    });

    expect(plan.args).toStrictEqual(['--debug', '--permission-mode', 'auto', '--no-leader']);
  },
);

test("it plans a terminal spawn with the session's tools in place of the entry's --disallowed-tools, which Grok would let win", () => {
  const config = parseConfig([GROK_PLUGIN], {
    agents: { grok: { args: ['--disallowed-tools', 'run_terminal_cmd', '--debug'] } },
  });

  const plan = createGrokAdapter(getAgentEntry(config, 'grok')).planSpawn({
    prompt: '',
    resume: false,
    tools: ['read_file', 'run_terminal_cmd'],
  });

  expect(plan.args).toStrictEqual([
    '--debug',
    '--tools',
    'read_file,run_terminal_cmd',
    '--no-leader',
  ]);
});

test("it plans a guest spawn as the terminal command with the entry's and the target's env, and no files", () => {
  const config = parseConfig([GROK_PLUGIN], {
    agents: { grok: { env: { NOTES_VAULT: 'desk/notes-key' } } },
  });

  const plan = createGrokAdapter(getAgentEntry(config, 'grok')).planGuestSpawn(
    { prompt: 'go', resume: false, model: 'grok-code-fast' },
    {
      atc: null,
      directory: '/home/guest/.atc/guest/sessions/s1',
      sessionEnv: { NOTES_REGION: 'eu' },
    },
  );

  expect(plan).toStrictEqual({
    bin: 'grok',
    args: ['-m', 'grok-code-fast', '--no-leader', 'go'],
    env: { NOTES_VAULT: 'desk/notes-key', NOTES_REGION: 'eu' },
    files: {},
  });
});

test("it plans a guest spawn with skills under a Grok home of the session's own in the guest, with a copy of each skill", () => {
  const ctx = setupTest();
  const skill = join(ctx.directory, 'release-notes');

  mkdirSync(skill);
  writeFileSync(join(skill, 'SKILL.md'), 'Write the notes.\n');

  const plan = createGrokAdapter(
    getAgentEntry(parseConfig([GROK_PLUGIN], {}), 'grok'),
  ).planGuestSpawn(
    { prompt: '', resume: false, skills: [skill] },
    { atc: null, directory: '/home/guest/.atc/guest/sessions/s1' },
  );

  expect(plan).toStrictEqual({
    bin: 'sh',
    args: [
      '-c',
      expect.any(String),
      'sh',
      'GROK_HOME',
      '/home/guest/.atc/guest/sessions/s1/grok-terminal-home',
      '',
      '/home/guest/.atc/guest/sessions/s1/atc-skills/skills',
      '.grok',
      'grok',
      '--no-leader',
    ],
    files: { 'atc-skills/skills/release-notes/SKILL.md': Buffer.from('Write the notes.\n') },
  });
});

test("it runs a terminal spawn with skills under a Grok home of the session's own, whose skills folder holds a copy of each", async () => {
  const ctx = setupTest();
  const skill = join(ctx.directory, 'release-notes');

  mkdirSync(skill);
  writeFileSync(join(skill, 'SKILL.md'), '---\nname: release-notes\n---\nWrite the notes.\n');

  const adapter = createGrokAdapter(
    getAgentEntry(parseConfig([GROK_PLUGIN], {}), 'grok'),
    join(ctx.directory, 'owner'),
    join(ctx.directory, 'state'),
  );

  const plan = adapter.planSpawn(
    { prompt: '', resume: false, skills: [skill] },
    toSessionID('s-1'),
  );

  const run = await runLocalCommand({
    argv: [
      plan.bin,
      ...plan.args.slice(0, -2),
      'sh',
      '-c',
      'cat "$GROK_HOME/skills/release-notes/SKILL.md"',
    ],
    cwd: ctx.directory,
  });

  expect(run).toStrictEqual({
    exitCode: 0,
    stdout: '---\nname: release-notes\n---\nWrite the notes.\n',
    stderr: '',
  });
});

test("it plans a headless turn with the entry's args, in a home that links the adapter's Grok home when the spawn read none", () => {
  const config = parseConfig([GROK_PLUGIN], {
    agents: {
      grok: { args: ['--sandbox', 'read-only', '--disallowed-tools', 'run_terminal_cmd'] },
    },
  });

  const adapter = createGrokAdapter(getAgentEntry(config, 'grok'), '/home/dev/.grok');

  invariant(adapter.headless !== null);

  const plan = adapter.headless.planTurn(
    buildMockTurnRequest({
      cwd: '/work/widgets',
      prompt: 'keep going',
      directory: '/state/sessions/s-1',
    }),
  );

  expect(plan).toStrictEqual({
    bin: 'sh',
    args: [
      '-c',
      GROK_HOME_LAUNCH_SCRIPT,
      'sh',
      '/state/sessions/s-1/grok-home',
      '/home/dev/.grok',
      '/state/sessions/s-1/atc-skills/skills',
      'grok',
      '--sandbox',
      'read-only',
      '--disallowed-tools',
      'run_terminal_cmd',
      '-p',
      '--output-format',
      'streaming-messages-json',
    ],
    env: { GROK_HOME: '/state/sessions/s-1/grok-home' },
    stdin: 'keep going',
    files: {},
  });
});
