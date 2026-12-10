import { expect, test } from 'bun:test';
import { statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseConfig } from '@atc/config';
import { getAgentEntry } from '@atc/config/test-utils/get-agent-entry';
import { buildAgentEnvFilePath, buildHostFiles } from '@atc/plugin-api';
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

test('it takes neither a model nor an effort from a spawn', () => {
  const adapter = createGrokAdapter(getAgentEntry(parseConfig([GROK_PLUGIN], {}), 'grok'));

  expect(adapter.profile.spawnOptions).toStrictEqual({
    model: {
      supported: false,
      values: null,
      examples: [],
      default: null,
      backendEffect: null,
      note: 'atc does not pass this option to Grok.',
    },
    effort: {
      supported: false,
      values: null,
      examples: [],
      default: null,
      backendEffect: null,
      note: 'atc does not pass this option to Grok.',
    },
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

  const plan = adapter.headless.planTurn({
    cwd: '/work/widgets',
    prompt: 'keep going',
    directory: '/state/sessions/s-1',
  });

  expect(plan).toStrictEqual({
    bin: 'sh',
    args: [
      '-c',
      GROK_HOME_LAUNCH_SCRIPT,
      'sh',
      '/state/sessions/s-1/grok-home',
      '/home/dev/.grok',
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
