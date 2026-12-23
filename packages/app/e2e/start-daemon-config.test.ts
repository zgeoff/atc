import { expect, test } from 'bun:test';
import {
  chmodSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { resolvePaths } from '@atc/config';
import { isRecord } from '@atc/core';
import { getRecord } from '@atc/core/test-utils/get-record';
import { getRecords } from '@atc/core/test-utils/get-records';
import { resolveATCCommand } from '@atc/core/test-utils/resolve-atc-command';
import { createStubClaude } from '@atc/harness-claude/test-utils/create-stub-claude';
import { createStubCodex } from '@atc/harness-codex/test-utils/create-stub-codex';
import { createStubGrok } from '@atc/harness-grok/test-utils/create-stub-grok';
import { startDaemonProcess } from '@atc/lifecycle/test-utils/start-daemon-process';
import { buildMockFleetEntry } from '@atc/store/test-utils/build-mock-fleet-entry';
import { openTestStateStore } from '@atc/store/test-utils/open-test-state-store';
import { toAgentSessionID } from '@atcx/contract';
import { registerTestCleanup, waitFor } from '@zgeoff/testing';
import { createTempDir } from '@zgeoff/testing/fs';
import invariant from 'tiny-invariant';
import { createStubComposer } from '../src/test-utils/create-stub-composer';

function setupTest() {
  const temporaryDirectory = createTempDir('atc-e2e-config-');
  const atc = resolveATCCommand();
  const composer = createStubComposer(temporaryDirectory.path);
  const configDir = join(temporaryDirectory.path, '.config', 'atc');

  mkdirSync(configDir, { recursive: true });

  return {
    home: temporaryDirectory.path,
    paths: resolvePaths({
      HOME: temporaryDirectory.path,
      XDG_RUNTIME_DIR: temporaryDirectory.path,
    }),
    atc,
    configDir,
    configPath: join(configDir, 'config.json'),
    claude: createStubClaude(temporaryDirectory.path, { atc, composer }),
    grok: createStubGrok(temporaryDirectory.path, { atc, composer }),
    codex: createStubCodex(temporaryDirectory.path, { atc, composer }),
  };
}

test('it starts with a broken config, prints the problem, and refuses every spawn, local included', async () => {
  const ctx = setupTest();

  writeFileSync(ctx.configPath, '{ "targets": { "box": { "provider": "imp" } },');

  // The broken file drops the configured claude binary, so the default name
  // resolves on PATH to the stub.
  mkdirSync(join(ctx.home, 'bin'));
  symlinkSync(ctx.claude, join(ctx.home, 'bin', 'claude'));

  const daemon = startDaemonProcess({
    command: ctx.atc,
    home: ctx.home,
    env: { PATH: `${join(ctx.home, 'bin')}:/usr/sbin:/usr/bin:/bin` },
  });

  const client = await daemon.openClient();

  await client.sendHello('atc/test');

  const spawn = client.sendRequest('session.spawn', { cwd: ctx.home, target: 'local' });
  const listed = client.sendRequest('session.list');

  await expect(spawn).rejects.toMatchObject({
    code: 'target_config_invalid',
    data: { problem: 'config_malformed', path: ctx.configPath },
  });

  await expect(listed).resolves.toStrictEqual({ sessions: [] });

  expect(daemon.readStderr()).toInclude(
    `atc daemon: config: ${ctx.configPath} cannot be used (config_malformed: `,
  );
});

test('it updates a config with old setting names at start, keeps the old file, and says what it changed once', async () => {
  const ctx = setupTest();

  const original = JSON.stringify({
    claudeBin: ctx.claude,
    dirs: { roots: ['~/code'] },
    mcpHTTP: { port: 7000 },
  });

  writeFileSync(ctx.configPath, original);

  const daemon = startDaemonProcess({ command: ctx.atc, home: ctx.home });

  const client = await daemon.openClient();

  await client.sendHello('atc/test');

  const listed = await client.sendRequest('agents.list');

  const backup = readdirSync(ctx.configDir).find((name) => name !== 'config.json');
  const updated: unknown = JSON.parse(readFileSync(ctx.configPath, 'utf8'));

  invariant(backup !== undefined, 'the daemon wrote no backup');

  expect({
    targetErrors: listed['targetErrors'],
    config: updated,
    backup: readFileSync(join(ctx.configDir, backup), 'utf8'),
  }).toStrictEqual({
    targetErrors: [],
    config: {
      agents: { claude: { bin: ctx.claude }, grok: {}, codex: {} },
      sources: { dirs: { roots: ['~/code'] }, github: {}, git: {} },
      mcpHTTP: { port: 7000 },
    },
    backup: original,
  });

  expect(daemon.readStderr()).toInclude(
    `atc daemon: config: config.json is updated to the current setting names: claudeBin is now agents.claude.bin, dirs is now sources.dirs; the old file is kept at ${realpathSync(join(ctx.configDir, backup))}`,
  );

  // a dotfiles tool puts the old file back
  writeFileSync(ctx.configPath, original);

  await daemon.restart('SIGTERM');
  await daemon.openClient();

  const rewritten: unknown = JSON.parse(readFileSync(ctx.configPath, 'utf8'));

  invariant(isRecord(rewritten), 'the config is not an object');

  expect({
    files: readdirSync(ctx.configDir).toSorted(),
    names: Object.keys(rewritten),
    reported: daemon.readStderr().includes('setting names'),
  }).toStrictEqual({
    files: ['config.json', backup],
    names: ['agents', 'sources', 'mcpHTTP'],
    reported: false,
  });
});

test('it runs on a read-only config with old setting names, leaves the file alone, and names each change', async () => {
  const ctx = setupTest();
  const original = JSON.stringify({ claudeBin: ctx.claude, workspaces: { githubOwner: 'acme' } });

  writeFileSync(ctx.configPath, original);
  chmodSync(ctx.configPath, 0o444);

  const daemon = startDaemonProcess({ command: ctx.atc, home: ctx.home });

  const client = await daemon.openClient();

  await client.sendHello('atc/test');
  await client.sendRequest('session.spawn', { cwd: ctx.home, target: 'local' });

  const listed = await client.sendRequest('session.list');

  expect({
    sessions: getRecords(listed, 'sessions').length,
    files: readdirSync(ctx.configDir),
    text: readFileSync(ctx.configPath, 'utf8'),
  }).toStrictEqual({ sessions: 1, files: ['config.json'], text: original });

  expect(daemon.readStderr()).toInclude(
    'atc daemon: config: config.json uses old setting names, and atc reads them as the current ones because it cannot update the file (the file is read-only): claudeBin is now agents.claude.bin, workspaces.githubOwner is now sources.github.owner',
  );
});

test('it starts two daemons at once on one old config and leaves one whole file and one backup', async () => {
  const ctx = setupTest();
  const other = createTempDir('atc-e2e-config-other-');

  mkdirSync(join(other.path, '.config'));
  symlinkSync(ctx.configDir, join(other.path, '.config', 'atc'));
  writeFileSync(ctx.configPath, JSON.stringify({ claudeBin: ctx.claude }));

  const daemons = [ctx.home, other.path].map((home) =>
    startDaemonProcess({ command: ctx.atc, home }),
  );

  await Promise.all(daemons.map((daemon) => daemon.openClient()));

  const updated: unknown = JSON.parse(readFileSync(ctx.configPath, 'utf8'));

  expect({
    config: updated,
    count: readdirSync(ctx.configDir).length,
  }).toStrictEqual({
    config: { agents: { claude: { bin: ctx.claude }, grok: {}, codex: {} } },
    count: 2,
  });
});

test('it leaves each imp target unusable and the local target usable for a profile whose secret name impd refuses', async () => {
  const ctx = setupTest();

  writeFileSync(
    ctx.configPath,
    JSON.stringify({
      agents: { claude: { kind: 'claude', bin: ctx.claude } },
      authProfiles: {
        notes: {
          secret: 'Notes_Key',
          host: 'notes.example.com',
          header: 'authorization',
          scheme: 'bearer',
        },
      },
      targets: {
        local: { provider: 'local-pty' },
        cloud: { provider: 'imp', url: 'http://127.0.0.1:9', tokenEnv: 'EXAMPLE_TOKEN' },
        lab: { provider: 'imp', url: 'http://127.0.0.1:9', tokenEnv: 'EXAMPLE_TOKEN' },
      },
    }),
  );

  const daemon = startDaemonProcess({
    command: ctx.atc,
    home: ctx.home,
    env: { EXAMPLE_TOKEN: 'fixture-token' },
  });

  const client = await daemon.openClient();

  await client.sendHello('atc/test');

  const listed = await client.sendRequest('agents.list');

  expect(
    getRecords(listed, 'targets').map((target) => [target['id'], target['available']]),
  ).toStrictEqual([
    ['local', true],
    ['cloud', false],
    ['lab', false],
  ]);

  expect(listed['targetErrors']).toStrictEqual([
    {
      scope: 'target',
      target: 'cloud',
      problem:
        'target "cloud" cannot use authProfiles.notes: its secret must be a lowercase letter followed by up to 30 lowercase letters, digits or hyphens, the secret names impd accepts',
    },
    {
      scope: 'target',
      target: 'lab',
      problem:
        'target "lab" cannot use authProfiles.notes: its secret must be a lowercase letter followed by up to 30 lowercase letters, digits or hyphens, the secret names impd accepts',
    },
  ]);
});

test('it starts and lists the target for a config with a sprites target', async () => {
  const ctx = setupTest();
  const tokenPath = join(ctx.home, 'sprites-token');

  writeFileSync(tokenPath, 'example-org/example-id/example-token-id/example-secret', {
    mode: 0o600,
  });

  writeFileSync(
    ctx.configPath,
    JSON.stringify({
      agents: { claude: { kind: 'claude', bin: ctx.claude } },
      targets: {
        local: { provider: 'local-pty' },
        cloud: { provider: 'sprites', tokenFile: tokenPath, spritePrefix: 'atc-e2e-' },
      },
    }),
  );

  const daemon = startDaemonProcess({ command: ctx.atc, home: ctx.home });

  const client = await daemon.openClient();

  await client.sendHello('atc/test');

  const listed = await client.sendRequest('agents.list');

  expect(getRecords(listed, 'targets').map((target) => target['id'])).toStrictEqual([
    'local',
    'cloud',
  ]);
});

test('it lists exactly the agents of an agents map and prints no old-key line', async () => {
  const ctx = setupTest();

  writeFileSync(
    ctx.configPath,
    JSON.stringify({
      agents: {
        'claude-b': { kind: 'claude', bin: ctx.claude },
        codex: { bin: ctx.codex },
      },
    }),
  );

  const daemon = startDaemonProcess({ command: ctx.atc, home: ctx.home });

  const client = await daemon.openClient();

  await client.sendHello('atc/test');

  const listed = await client.sendRequest('agents.list');

  expect(getRecords(listed, 'agents').map((agent) => agent['id'])).toStrictEqual([
    'claude-b',
    'codex',
  ]);

  expect(getRecord(listed, 'spawnDefaults')['agent']).toBe('claude-b');
  expect(daemon.readStderr()).not.toInclude('old agent keys');
});

test.each([
  [['dirs', 'git'], { dirs: { roots: ['~/code'] }, git: {} }],
  [['git', 'dirs'], { git: {}, dirs: { roots: ['~/code'] } }],
])('it lists exactly the sources of a sources map, in its order %p', async (order, sources) => {
  const ctx = setupTest();

  writeFileSync(ctx.configPath, JSON.stringify({ sources }));

  const daemon = startDaemonProcess({ command: ctx.atc, home: ctx.home });

  const client = await daemon.openClient();

  await client.sendHello('atc/test');

  const listed = await client.sendRequest('agents.list');

  expect(getRecords(listed, 'sources').map((source) => source['id'])).toStrictEqual(order);
});

test('it leaves out a github source whose gh does not exist, prints its line, and offers the others', async () => {
  const ctx = setupTest();

  writeFileSync(
    ctx.configPath,
    JSON.stringify({
      sources: { dirs: {}, github: { bin: join(ctx.home, 'missing', 'gh') }, git: {} },
    }),
  );

  const daemon = startDaemonProcess({ command: ctx.atc, home: ctx.home });

  const client = await daemon.openClient();

  await client.sendHello('atc/test');

  const listed = await client.sendRequest('agents.list');

  expect({
    sources: getRecords(listed, 'sources').map((source) => source['id']),
    stderr: daemon.readStderr(),
  }).toStrictEqual({
    sources: ['dirs', 'git'],
    stderr: expect.stringContaining(
      "atc daemon: config: sources.github: gh is not on the daemon's PATH; left out\n",
    ),
  });
});

test.each([
  [
    'JSON with a syntax error at the value',
    '{ "targets": { "local": { "provider": "local-pty" } }, "token": sk_fixture_NOT_A_SECRET_1234 }',
  ],
  [
    'a defaultTarget object holding the value',
    '{ "targets": { "local": { "provider": "local-pty" } }, "defaultTarget": { "token": "sk_fixture_NOT_A_SECRET_1234" } }',
  ],
  [
    'a malformed target entry holding the value',
    '{ "targets": { "local": { "provider": "local-pty" }, "box": { "provider": 7, "token": "sk_fixture_NOT_A_SECRET_1234" } } }',
  ],
])('it prints the config problem without the config value for %s', async (_label, text) => {
  const ctx = setupTest();

  writeFileSync(ctx.configPath, text);

  const daemon = startDaemonProcess({ command: ctx.atc, home: ctx.home });

  const client = await daemon.openClient();

  await client.sendHello('atc/test');

  const stderr = daemon.readStderr();

  expect(stderr).toInclude('atc daemon: config: ');
  expect(stderr).not.toInclude('sk_fixture_NOT_A_SECRET_1234');
});

test('it restores the stored fleet by itself when the config leaves restoreFleetOnRestart unset', async () => {
  const ctx = setupTest();

  writeFileSync(ctx.configPath, JSON.stringify({ agents: { claude: { bin: ctx.claude } } }));
  writeFileSync(join(ctx.home, 'fake-claude-own-id'), '');
  mkdirSync(ctx.paths.stateDir, { recursive: true });

  const seed = await openTestStateStore(ctx.paths.dbFile);

  registerTestCleanup(() => seed.stop());

  await seed.writeFleet([
    buildMockFleetEntry({
      name: 'one',
      cwd: ctx.home,
      agentSessionID: toAgentSessionID('fake-a'),
    }),
    buildMockFleetEntry({
      name: 'two',
      cwd: ctx.home,
      agentSessionID: toAgentSessionID('fake-b'),
    }),
  ]);

  await seed.stop();

  const daemon = startDaemonProcess({ command: ctx.atc, home: ctx.home });

  const client = await daemon.openClient();

  await client.sendHello('atc/test');

  // A terminal lists as soon as it is adopted, before its agent has run, so the wait also covers both agents' starts.
  const sessions = await waitFor(async () => {
    const reply = await client.sendRequest('session.list');

    const listed = getRecords(reply, 'sessions');

    expect(listed.map((session) => session['mode'])).toStrictEqual(['pty', 'pty']);

    expect(
      readFileSync(join(ctx.home, 'fake-claude-starts.log'), 'utf8').trim().split('\n'),
    ).toHaveLength(2);

    return listed;
  });

  expect(sessions.map((session) => session['name'])).toIncludeSameMembers(['one', 'two']);
});

test('it starts with an empty fleet beside a fleet.json and no state database', async () => {
  const ctx = setupTest();

  writeFileSync(ctx.configPath, JSON.stringify({ agents: { claude: { bin: ctx.claude } } }));
  mkdirSync(ctx.paths.stateDir, { recursive: true });

  writeFileSync(
    join(ctx.paths.stateDir, 'fleet.json'),
    JSON.stringify([
      { name: 'one', cwd: ctx.home, agentSessionID: 'fake-a' },
      { name: 'two', cwd: ctx.home, agentSessionID: 'fake-b' },
    ]),
  );

  const daemon = startDaemonProcess({ command: ctx.atc, home: ctx.home });

  const client = await daemon.openClient();

  // The daemon opens its store before it answers the hello.
  await client.sendHello('atc/test');

  const store = await openTestStateStore(ctx.paths.dbFile);

  registerTestCleanup(() => store.stop());

  const fleet = await store.loadFleet();

  expect(fleet).toStrictEqual([]);
});

test('it starts on a config that holds the placeholder an earlier release wrote and replaces it in the file', async () => {
  const ctx = setupTest();

  writeFileSync(
    ctx.configPath,
    JSON.stringify({
      agents: { claude: { kind: 'claude', bin: ctx.claude } },
      authProfiles: {
        vault: {
          secret: 'vault-token',
          host: 'vault.example.com',
          header: 'authorization',
          scheme: 'bearer',
          env: { VAULT_TOKEN: 'imp-broker-placeholder' },
        },
      },
    }),
  );

  const daemon = startDaemonProcess({ command: ctx.atc, home: ctx.home });

  const client = await daemon.openClient();

  await client.sendHello('atc/test');

  expect(daemon.readStderr()).toInclude(
    'config.json is updated to the current setting names: imp-broker-placeholder is now broker-placeholder;',
  );

  expect(readFileSync(ctx.configPath, 'utf8')).toInclude('"VAULT_TOKEN": "broker-placeholder"');
});
