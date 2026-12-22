import { expect, test } from 'bun:test';
import { writeFileSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createGitFixture } from '@atc/core/test-utils/create-git-fixture';
import { buildStubGH } from '@atc/daemon/test-utils/build-stub-gh';
import { createLocalPTYProvider } from '@atc/execution-local';
import { createStubDirProvider } from '@atc/execution-local/test-utils/create-stub-dir-provider';
import { runCommand } from '@atc/lifecycle/run-command';
import { buildMockAgentAdapter } from '@atc/plugin-api/test-utils/build-mock-agent-adapter';
import { buildMockHostServices } from '@atc/plugin-api/test-utils/build-mock-host-services';
import { buildDirsSource } from '@atc/source-dirs';
import { buildGitSource } from '@atc/source-git';
import { buildGitHubSource } from '@atc/source-github';
import { updateEnv } from '@zgeoff/testing';
import { createStubBin } from '@zgeoff/testing/bin';
import { createTempDir } from '@zgeoff/testing/fs';
import { startTestDaemon } from '../test-utils/start-test-daemon';
import { createBuiltinSources } from './create-builtin-sources';

function setupTest() {
  const temp = createTempDir('atc-builtin-sources-');

  return { homeDir: temp.path, gh: join(temp.path, 'gh') };
}

test('it builds one source per entry, in entry order, each under its entry id', () => {
  const ctx = setupTest();

  writeFileSync(ctx.gh, '#!/bin/sh\n', { mode: 0o755 });

  const built = createBuiltinSources({
    entries: [
      { id: 'git', kind: 'git' },
      { id: 'acme', kind: 'github', owner: 'acme-tools', bin: ctx.gh },
      { id: 'local', kind: 'dirs', roots: [] },
    ],
    homeDir: ctx.homeDir,
    host: buildMockHostServices(),
  });

  expect({
    sources: built.sources.map((source) => [source.id, source.kind]),
    problems: built.problems,
  }).toStrictEqual({
    sources: [
      ['git', 'git'],
      ['acme', 'git'],
      ['local', 'path'],
    ],
    problems: [],
  });
});

test('it leaves out a GitHub entry whose gh does not exist, with one line, and offers the others', () => {
  const ctx = setupTest();

  const built = createBuiltinSources({
    entries: [
      { id: 'dirs', kind: 'dirs', roots: [] },
      { id: 'github', kind: 'github', owner: null, bin: ctx.gh },
      { id: 'git', kind: 'git' },
    ],
    homeDir: ctx.homeDir,
    host: buildMockHostServices(),
  });

  expect({
    sources: built.sources.map((source) => source.id),
    problems: built.problems,
  }).toStrictEqual({
    sources: ['dirs', 'git'],
    problems: ["sources.github: gh is not on the daemon's PATH; left out"],
  });
});

test('it lists the sources it offers in order in agents.list', async () => {
  const daemon = await startTestDaemon({
    prefix: 'atc-daemon-sources-',
    options: (paths) => ({
      // The fixture's upstream is read over file URLs, so the file transport must be allowed.
      gitTransports: ['https', 'ssh', 'file'],
      adapter: buildMockAgentAdapter(),
      principals: null,
      sources: [
        buildDirsSource({
          id: 'dirs',
          roots: [],
          readZoxideDirs: () => Promise.resolve([]),
          homeDir: paths.directory,
        }),
        buildGitHubSource({
          id: 'github',
          run: runCommand,
          bin: join(paths.directory, 'gh'),
          owner: null,
        }),
        buildGitSource('git'),
      ],
    }),
  });

  const listed = await daemon.client.sendRequest('agents.list');

  expect(listed['sources']).toStrictEqual([
    { id: 'dirs', label: 'directory on the daemon host', kind: 'path' },
    { id: 'github', label: 'GitHub repository', kind: 'git' },
    { id: 'git', label: 'git URL', kind: 'git' },
  ]);
});

test('it lists the spawn history, then the roots, then zoxide, as directories on the daemon host', async () => {
  const daemon = await startTestDaemon({
    prefix: 'atc-daemon-sources-',
    options: (paths) => ({
      // The 'file' transport is enabled because probes and git sources read the fixture's upstream over file URLs.
      gitTransports: ['https', 'ssh', 'file'],
      adapter: buildMockAgentAdapter(),
      principals: null,
      sources: [
        buildDirsSource({
          id: 'dirs',
          roots: [join(paths.directory, 'roots')],
          readZoxideDirs: () =>
            Promise.resolve([join(paths.directory, 'zoxide-dir'), join(paths.directory, 'gone')]),
          homeDir: paths.directory,
        }),
      ],
    }),
  });

  await mkdir(join(daemon.directory, 'work'));
  await mkdir(join(daemon.directory, 'roots', 'proj'), { recursive: true });
  await mkdir(join(daemon.directory, 'zoxide-dir'));

  await daemon.client.sendRequest('session.spawn', {
    cwd: join(daemon.directory, 'work'),
    cols: 80,
    rows: 24,
  });

  const listed = await daemon.client.sendRequest('sources.list', { source: 'dirs' });

  expect(listed).toStrictEqual({
    source: 'dirs',
    scope: null,
    candidates: [
      { label: '~/work', pick: { kind: 'path', directory: join(daemon.directory, 'work') } },
      {
        label: '~/roots/proj',
        pick: { kind: 'path', directory: join(daemon.directory, 'roots', 'proj') },
      },
      {
        label: '~/zoxide-dir',
        pick: { kind: 'path', directory: join(daemon.directory, 'zoxide-dir') },
      },
    ],
  });
});

test('it lists the owner the directories spawned on every target', async () => {
  const daemon = await startTestDaemon({
    prefix: 'atc-daemon-sources-',
    options: (paths) => ({
      gitTransports: ['https', 'ssh', 'file'],
      adapter: buildMockAgentAdapter(),
      targets: [
        {
          id: 'local',
          kind: 'local-pty',
          options: {},
          identity: 'test:local',
          provider: createLocalPTYProvider(),
        },
        {
          id: 'box',
          kind: 'fixture-dir',
          options: {},
          identity: 'test:box',
          provider: createStubDirProvider(),
        },
      ],
      principals: new Map([['alice', ['box']]]),
      sources: [
        buildDirsSource({
          id: 'dirs',
          roots: [],
          readZoxideDirs: () => Promise.resolve([]),
          homeDir: paths.directory,
        }),
      ],
    }),
  });

  await mkdir(join(daemon.directory, 'work'));
  await mkdir(join(daemon.directory, 'box-dir'));

  await daemon.client.sendRequest('session.spawn', {
    cwd: join(daemon.directory, 'work'),
    target: 'local',
    cols: 80,
    rows: 24,
  });

  await daemon.client.sendRequest('session.spawn', {
    cwd: join(daemon.directory, 'box-dir'),
    target: 'box',
    cols: 80,
    rows: 24,
  });

  const listed = await daemon.client.sendRequest('sources.list', { source: 'dirs', target: 'box' });

  expect(listed['candidates']).toIncludeSameMembers([
    { label: '~/work', pick: { kind: 'path', directory: join(daemon.directory, 'work') } },
    { label: '~/box-dir', pick: { kind: 'path', directory: join(daemon.directory, 'box-dir') } },
  ]);
});

test('it lists a principal only the directories spawned on targets it may use', async () => {
  const daemon = await startTestDaemon({
    prefix: 'atc-daemon-sources-',
    options: (paths) => ({
      // The fixture's upstream is read over file URLs, so the file transport must be allowed.
      gitTransports: ['https', 'ssh', 'file'],
      adapter: buildMockAgentAdapter(),
      targets: [
        {
          id: 'local',
          kind: 'local-pty',
          options: {},
          identity: 'test:local',
          provider: createLocalPTYProvider(),
        },
        {
          id: 'box',
          kind: 'fixture-dir',
          options: {},
          identity: 'test:box',
          provider: createStubDirProvider(),
        },
      ],
      principals: new Map([['alice', ['box']]]),
      sources: [
        buildDirsSource({
          id: 'dirs',
          roots: [],
          readZoxideDirs: () => Promise.resolve([]),
          homeDir: paths.directory,
        }),
      ],
    }),
  });

  await mkdir(join(daemon.directory, 'work'));
  await mkdir(join(daemon.directory, 'box-dir'));

  await daemon.client.sendRequest('session.spawn', {
    cwd: join(daemon.directory, 'work'),
    target: 'local',
    cols: 80,
    rows: 24,
  });

  await daemon.client.sendRequest('session.spawn', {
    cwd: join(daemon.directory, 'box-dir'),
    target: 'box',
    cols: 80,
    rows: 24,
  });

  const alice = await daemon.openClient({ principal: 'alice' });
  const listed = await alice.sendRequest('sources.list', { source: 'dirs', target: 'box' });

  expect(listed['candidates']).toStrictEqual([
    { label: '~/box-dir', pick: { kind: 'path', directory: join(daemon.directory, 'box-dir') } },
  ]);
});

test('it lists the configured GitHub owner through gh at the clone URL gh prefers', async () => {
  const daemon = await startTestDaemon({
    prefix: 'atc-daemon-sources-',
    options: (paths) => ({
      // The 'file' transport is enabled because the fixture's upstream is read over file URLs.
      gitTransports: ['https', 'ssh', 'file'],
      adapter: buildMockAgentAdapter(),
      principals: null,
      sources: [
        buildGitHubSource({
          id: 'github',
          run: runCommand,
          bin: join(paths.directory, 'gh'),
          owner: 'acme',
        }),
      ],
    }),
  });

  createStubBin(daemon.directory, 'gh', {
    script: buildStubGH({
      replies: {
        config: { stdout: 'ssh\n' },
        repo: {
          stdout:
            '[{"nameWithOwner":"acme/app","description":"the app","isPrivate":true,"url":"https://github.com/acme/app","sshUrl":"git@github.com:acme/app.git"},{"nameWithOwner":"acme/web","description":null,"isPrivate":false,"url":"https://github.com/acme/web","sshUrl":"git@github.com:acme/web.git"}]\n',
        },
      },
      argvFile: join(daemon.directory, 'gh-argv'),
    }),
  });

  const listed = await daemon.client.sendRequest('sources.list', { source: 'github' });
  const argv = await readFile(join(daemon.directory, 'gh-argv'), 'utf8');

  expect(listed).toStrictEqual({
    source: 'github',
    scope: 'acme',
    candidates: [
      {
        label: 'acme/app',
        detail: 'private · the app',
        pick: { kind: 'git', url: 'git@github.com:acme/app.git' },
      },
      { label: 'acme/web', pick: { kind: 'git', url: 'git@github.com:acme/web.git' } },
    ],
  });

  expect(argv).toStartWith('repo list acme --limit');
});

test('it lists the scope a request holds over the configured owner, at https URLs by default', async () => {
  const daemon = await startTestDaemon({
    prefix: 'atc-daemon-sources-',
    options: (paths) => ({
      // The fixture's upstream is read over file URLs, so the file transport must be allowed.
      gitTransports: ['https', 'ssh', 'file'],
      adapter: buildMockAgentAdapter(),
      principals: null,
      sources: [
        buildGitHubSource({
          id: 'github',
          run: runCommand,
          bin: join(paths.directory, 'gh'),
          owner: 'acme',
        }),
      ],
    }),
  });

  createStubBin(daemon.directory, 'gh', {
    script: buildStubGH({
      replies: {
        config: { exitCode: 1 },
        repo: {
          stdout:
            '[{"nameWithOwner":"other-org/app","description":"","isPrivate":false,"url":"https://github.com/other-org/app","sshUrl":"git@github.com:other-org/app.git"}]\n',
        },
      },
      argvFile: join(daemon.directory, 'gh-argv'),
    }),
  });

  const listed = await daemon.client.sendRequest('sources.list', {
    source: 'github',
    scope: 'other-org',
  });

  const argv = await readFile(join(daemon.directory, 'gh-argv'), 'utf8');

  expect(listed).toStrictEqual({
    source: 'github',
    scope: 'other-org',
    candidates: [
      {
        label: 'other-org/app',
        pick: { kind: 'git', url: 'https://github.com/other-org/app.git' },
      },
    ],
  });

  expect(argv).toStartWith('repo list other-org --limit');
});

test('it refuses a GitHub scope gh could read as an option, running no gh', async () => {
  const daemon = await startTestDaemon({
    prefix: 'atc-daemon-sources-',
    options: (paths) => ({
      // The fixture's upstream is read over file URLs, so the file transport must be allowed.
      gitTransports: ['https', 'ssh', 'file'],
      adapter: buildMockAgentAdapter(),
      principals: null,
      sources: [
        buildGitHubSource({
          id: 'github',
          run: runCommand,
          bin: join(paths.directory, 'gh'),
          owner: null,
        }),
      ],
    }),
  });

  createStubBin(daemon.directory, 'gh', {
    script: buildStubGH({
      replies: { repo: { stdout: '[]\n' } },
      argvFile: join(daemon.directory, 'gh-argv'),
    }),
  });

  const listed = daemon.client.sendRequest('sources.list', {
    source: 'github',
    scope: '--hostname=evil',
  });

  await Promise.allSettled([listed]);

  const ran = await Bun.file(join(daemon.directory, 'gh-argv')).exists();

  await expect(listed).rejects.toMatchObject({ code: 'bad_args' });

  expect(ran).toBeFalse();
});

test('it refuses a GitHub listing on a host without gh as github_unavailable', async () => {
  const daemon = await startTestDaemon({
    prefix: 'atc-daemon-sources-',
    options: (paths) => ({
      // The fixture's upstream is read over file URLs.
      gitTransports: ['https', 'ssh', 'file'],
      adapter: buildMockAgentAdapter(),
      principals: null,
      sources: [
        buildGitHubSource({
          id: 'github',
          run: runCommand,
          bin: join(paths.directory, 'gh'),
          owner: null,
        }),
      ],
    }),
  });

  const listed = daemon.client.sendRequest('sources.list', { source: 'github' });

  await expect(listed).rejects.toMatchObject({
    code: 'github_unavailable',
    data: { problem: 'not_installed' },
  });
});

test('it refuses a git source listing for a target that cannot take a workspace', async () => {
  const daemon = await startTestDaemon({
    prefix: 'atc-daemon-sources-',
    options: () => ({
      // Probes and git sources read the fixture's upstream over file URLs.
      gitTransports: ['https', 'ssh', 'file'],
      adapter: buildMockAgentAdapter(),
      targets: [
        {
          id: 'local',
          kind: 'local-pty',
          options: {},
          identity: 'test:local',
          provider: createLocalPTYProvider(),
        },

        {
          id: 'bare',
          kind: 'fixture-dir',
          options: {},
          identity: 'test:bare',
          provider: createStubDirProvider({ lacking: ['transfer'] }),
        },
      ],
      principals: null,
      sources: [buildGitSource('git')],
    }),
  });

  const listed = daemon.client.sendRequest('sources.list', { source: 'git', target: 'bare' });

  await expect(listed).rejects.toMatchObject({ code: 'unsupported_operation' });
});

test('it lists directories for a target that cannot take a workspace', async () => {
  const daemon = await startTestDaemon({
    prefix: 'atc-daemon-sources-',
    options: (paths) => ({
      // Probes and git sources read the fixture's upstream over file URLs.
      gitTransports: ['https', 'ssh', 'file'],
      adapter: buildMockAgentAdapter(),
      targets: [
        {
          id: 'local',
          kind: 'local-pty',
          options: {},
          identity: 'test:local',
          provider: createLocalPTYProvider(),
        },

        {
          id: 'bare',
          kind: 'fixture-dir',
          options: {},
          identity: 'test:bare',
          provider: createStubDirProvider({ lacking: ['transfer'] }),
        },
      ],
      principals: null,
      sources: [
        buildDirsSource({
          id: 'dirs',
          roots: [join(paths.directory, 'roots')],
          readZoxideDirs: () => Promise.resolve([]),
          homeDir: paths.directory,
        }),
      ],
    }),
  });

  await mkdir(join(daemon.directory, 'roots', 'proj'), { recursive: true });

  const listed = await daemon.client.sendRequest('sources.list', {
    source: 'dirs',
    target: 'bare',
  });

  expect(listed).toStrictEqual({
    source: 'dirs',
    scope: null,
    candidates: [
      {
        label: '~/roots/proj',
        pick: { kind: 'path', directory: join(daemon.directory, 'roots', 'proj') },
      },
    ],
  });
});

test('it refuses a principal a source listing for the default target it may not use', async () => {
  const daemon = await startTestDaemon({
    prefix: 'atc-daemon-sources-',
    options: (paths) => ({
      // The 'file' transport is enabled because the fixture's upstream is read over file URLs.
      gitTransports: ['https', 'ssh', 'file'],
      adapter: buildMockAgentAdapter(),
      targets: [
        {
          id: 'local',
          kind: 'local-pty',
          options: {},
          identity: 'test:local',
          provider: createLocalPTYProvider(),
        },
        {
          id: 'box',
          kind: 'fixture-dir',
          options: {},
          identity: 'test:box',
          provider: createStubDirProvider(),
        },
      ],
      principals: new Map([['alice', ['box']]]),
      sources: [
        buildDirsSource({
          id: 'dirs',
          roots: [],
          readZoxideDirs: () => Promise.resolve([]),
          homeDir: paths.directory,
        }),
      ],
    }),
  });

  const alice = await daemon.openClient({ principal: 'alice' });

  const listed = alice.sendRequest('sources.list', { source: 'dirs' });

  await expect(listed).rejects.toMatchObject({
    code: 'target_forbidden',
    data: { target: 'local' },
  });
});

test('it refuses a source the daemon does not offer as unsupported', async () => {
  const daemon = await startTestDaemon({
    prefix: 'atc-daemon-sources-',
    options: () => ({
      // The fixture's upstream is only reachable over file URLs, so the file transport must be allowed.
      gitTransports: ['https', 'ssh', 'file'],
      adapter: buildMockAgentAdapter(),
      principals: null,
      sources: [buildGitSource('git')],
    }),
  });

  const listed = daemon.client.sendRequest('sources.interpret', { source: 'gitlab', input: 'x' });

  await expect(listed).rejects.toMatchObject({ code: 'unsupported' });
});

test.each([
  ['github', 'acme/', { kind: 'browse', scope: 'acme' }],
  ['github', 'acme/app', { kind: 'git', url: 'git@github.com:acme/app.git' }],
  ['github', 'acme/app.git', { kind: 'git', url: 'git@github.com:acme/app.git' }],
  ['github', 'app', { kind: 'none' }],
  ['git', '/srv/git/app.git', { kind: 'git', url: '/srv/git/app.git' }],
  ['git', 'git@example.com:acme/app.git', { kind: 'git', url: 'git@example.com:acme/app.git' }],
  ['git', 'acme/app', { kind: 'none' }],
  ['dirs', '/srv/work', { kind: 'path', directory: '/srv/work' }],
  ['dirs', 'work', { kind: 'none' }],
] as const)('it reads %s input %p as %p', async (source, input, expected) => {
  const daemon = await startTestDaemon({
    prefix: 'atc-daemon-sources-',
    options: (paths) => ({
      // The 'file' transport is allowed because the fixture's upstream is read over file URLs.
      gitTransports: ['https', 'ssh', 'file'],
      adapter: buildMockAgentAdapter(),
      principals: null,
      sources: [
        buildDirsSource({
          id: 'dirs',
          roots: [],
          readZoxideDirs: () => Promise.resolve([]),
          homeDir: paths.directory,
        }),
        buildGitHubSource({
          id: 'github',
          run: runCommand,
          bin: join(paths.directory, 'gh'),
          owner: null,
        }),
        buildGitSource('git'),
      ],
    }),
  });

  createStubBin(daemon.directory, 'gh', {
    script: buildStubGH({ replies: { config: { stdout: 'ssh\n' } } }),
  });

  const interpreted = await daemon.client.sendRequest('sources.interpret', { source, input });

  expect(interpreted).toStrictEqual(expected);
});

test('it reads a leading ~ in directory input as the daemon home', async () => {
  const daemon = await startTestDaemon({
    prefix: 'atc-daemon-sources-',
    options: (paths) => ({
      // The fixture's upstream is read over file URLs.
      gitTransports: ['https', 'ssh', 'file'],
      adapter: buildMockAgentAdapter(),
      principals: null,
      sources: [
        buildDirsSource({
          id: 'dirs',
          roots: [],
          readZoxideDirs: () => Promise.resolve([]),
          homeDir: paths.directory,
        }),
      ],
    }),
  });

  const interpreted = await daemon.client.sendRequest('sources.interpret', {
    source: 'dirs',
    input: '~/work',
  });

  expect(interpreted).toStrictEqual({ kind: 'path', directory: join(daemon.directory, 'work') });
});

test('it completes a typed ~ path against the daemon home', async () => {
  const daemon = await startTestDaemon({
    prefix: 'atc-daemon-sources-',
    options: (paths) => ({
      adapter: buildMockAgentAdapter(),
      principals: null,
      sources: [
        buildDirsSource({
          id: 'dirs',
          roots: [],
          readZoxideDirs: () => Promise.resolve([]),
          homeDir: paths.directory,
        }),
      ],
    }),
  });

  await mkdir(join(daemon.directory, 'alpha-work'));
  await mkdir(join(daemon.directory, 'beta-work'));

  const completed = await daemon.client.sendRequest('sources.complete', {
    source: 'dirs',
    input: '~/al',
  });

  expect(completed).toStrictEqual({
    completions: [
      {
        label: '~/alpha-work',
        pick: { kind: 'path', directory: join(daemon.directory, 'alpha-work') },
      },
    ],
  });
});

test('it completes a typed relative path under the directory the client sends', async () => {
  const daemon = await startTestDaemon({
    prefix: 'atc-daemon-sources-',
    options: (paths) => ({
      adapter: buildMockAgentAdapter(),
      principals: null,
      sources: [
        buildDirsSource({
          id: 'dirs',
          roots: [],
          readZoxideDirs: () => Promise.resolve([]),
          homeDir: paths.directory,
        }),
      ],
    }),
  });

  await mkdir(join(daemon.directory, 'client', 'gamma-work'), { recursive: true });
  await mkdir(join(daemon.directory, 'gamma-home'));

  const completed = await daemon.client.sendRequest('sources.complete', {
    source: 'dirs',
    input: './gam',
    clientCwd: join(daemon.directory, 'client'),
  });

  expect(completed).toStrictEqual({
    completions: [
      {
        label: '~/client/gamma-work',
        pick: { kind: 'path', directory: join(daemon.directory, 'client', 'gamma-work') },
      },
    ],
  });
});

test('it reads a typed relative path under the directory the client sends', async () => {
  const daemon = await startTestDaemon({
    prefix: 'atc-daemon-sources-',
    options: (paths) => ({
      adapter: buildMockAgentAdapter(),
      principals: null,
      sources: [
        buildDirsSource({
          id: 'dirs',
          roots: [],
          readZoxideDirs: () => Promise.resolve([]),
          homeDir: paths.directory,
        }),
      ],
    }),
  });

  const interpreted = await daemon.client.sendRequest('sources.interpret', {
    source: 'dirs',
    input: './delta',
    clientCwd: join(daemon.directory, 'client'),
  });

  expect(interpreted).toStrictEqual({
    kind: 'path',
    directory: join(daemon.directory, 'client', 'delta'),
  });
});

test('it completes nothing through a source that does not complete', async () => {
  const daemon = await startTestDaemon({
    prefix: 'atc-daemon-sources-',
    options: () => ({
      adapter: buildMockAgentAdapter(),
      principals: null,
      sources: [buildGitSource('git')],
    }),
  });

  const completed = await daemon.client.sendRequest('sources.complete', {
    source: 'git',
    input: '/srv/git/a',
  });

  expect(completed).toStrictEqual({ completions: [] });
});

test('it refuses a principal a completion for the default target it may not use', async () => {
  const daemon = await startTestDaemon({
    prefix: 'atc-daemon-sources-',
    options: (paths) => ({
      adapter: buildMockAgentAdapter(),
      targets: [
        {
          id: 'local',
          kind: 'local-pty',
          options: {},
          identity: 'test:local',
          provider: createLocalPTYProvider(),
        },
        {
          id: 'box',
          kind: 'fixture-dir',
          options: {},
          identity: 'test:box',
          provider: createStubDirProvider(),
        },
      ],
      principals: new Map([['alice', ['box']]]),
      sources: [
        buildDirsSource({
          id: 'dirs',
          roots: [],
          readZoxideDirs: () => Promise.resolve([]),
          homeDir: paths.directory,
        }),
      ],
    }),
  });

  const alice = await daemon.openClient({ principal: 'alice' });

  const completed = alice.sendRequest('sources.complete', { source: 'dirs', input: '~/' });

  await expect(completed).rejects.toMatchObject({
    code: 'target_forbidden',
    data: { target: 'local' },
  });
});

test('it completes a principal a path for a target it may use', async () => {
  const daemon = await startTestDaemon({
    prefix: 'atc-daemon-sources-',
    options: (paths) => ({
      adapter: buildMockAgentAdapter(),
      targets: [
        {
          id: 'local',
          kind: 'local-pty',
          options: {},
          identity: 'test:local',
          provider: createLocalPTYProvider(),
        },
        {
          id: 'box',
          kind: 'fixture-dir',
          options: {},
          identity: 'test:box',
          provider: createStubDirProvider(),
        },
      ],
      principals: new Map([['alice', ['box']]]),
      sources: [
        buildDirsSource({
          id: 'dirs',
          roots: [],
          readZoxideDirs: () => Promise.resolve([]),
          homeDir: paths.directory,
        }),
      ],
    }),
  });

  await mkdir(join(daemon.directory, 'alpha-work'));

  const alice = await daemon.openClient({ principal: 'alice' });

  const completed = await alice.sendRequest('sources.complete', {
    source: 'dirs',
    input: '~/al',
    target: 'box',
  });

  expect(completed).toStrictEqual({
    completions: [
      {
        label: '~/alpha-work',
        pick: { kind: 'path', directory: join(daemon.directory, 'alpha-work') },
      },
    ],
  });
});

test('it probes a git source for the target a principal may use', async () => {
  const git = await createGitFixture({ prefix: 'atc-daemon-sources-git-' });

  const daemon = await startTestDaemon({
    prefix: 'atc-daemon-sources-',
    options: () => ({
      // The 'file' transport is enabled because probes and git sources read the fixture's upstream over file URLs.
      gitTransports: ['https', 'ssh', 'file'],
      adapter: buildMockAgentAdapter(),
      targets: [
        {
          id: 'local',
          kind: 'local-pty',
          options: {},
          identity: 'test:local',
          provider: createLocalPTYProvider(),
        },
        {
          id: 'box',
          kind: 'fixture-dir',
          options: {},
          identity: 'test:box',
          provider: createStubDirProvider(),
        },
      ],
      principals: new Map([['alice', ['box']]]),
      sources: [buildGitSource('git')],
    }),
  });

  const alice = await daemon.openClient({ principal: 'alice' });

  const probed = await alice.sendRequest('git.probe', {
    url: git.upstream,
    ref: 'main',
    target: 'box',
  });

  expect(probed).toStrictEqual({
    url: git.upstream,
    head: 'main',
    refs: [{ name: 'main', kind: 'branch', sha: git.sha }],
    resolved: { sha: git.sha, branch: 'main' },
  });
});

test('it refuses a principal a probe for a target it may not use', async () => {
  const git = await createGitFixture({ prefix: 'atc-daemon-sources-git-' });

  const daemon = await startTestDaemon({
    prefix: 'atc-daemon-sources-',
    options: () => ({
      gitTransports: ['https', 'ssh', 'file'],
      adapter: buildMockAgentAdapter(),
      targets: [
        {
          id: 'local',
          kind: 'local-pty',
          options: {},
          identity: 'test:local',
          provider: createLocalPTYProvider(),
        },
        {
          id: 'box',
          kind: 'fixture-dir',
          options: {},
          identity: 'test:box',
          provider: createStubDirProvider(),
        },
      ],
      principals: new Map([['alice', ['box']]]),
      sources: [buildGitSource('git')],
    }),
  });

  const alice = await daemon.openClient({ principal: 'alice' });

  const probed = alice.sendRequest('git.probe', { url: git.upstream, target: 'local' });

  await expect(probed).rejects.toMatchObject({
    code: 'target_forbidden',
    data: { target: 'local' },
  });
});

test('it refuses a probe for a ref the upstream does not have as ref_not_found', async () => {
  const git = await createGitFixture({ prefix: 'atc-daemon-sources-git-' });

  const daemon = await startTestDaemon({
    prefix: 'atc-daemon-sources-',
    options: () => ({
      // The fixture's upstream is read over file URLs, so the file transport must be enabled.
      gitTransports: ['https', 'ssh', 'file'],
      adapter: buildMockAgentAdapter(),
      principals: null,
      sources: [buildGitSource('git')],
    }),
  });

  const probed = daemon.client.sendRequest('git.probe', { url: git.upstream, ref: 'nope' });

  await expect(probed).rejects.toMatchObject({ code: 'ref_not_found' });
});

test('it refuses a probe of an upstream git cannot read as clone_failed', async () => {
  const git = await createGitFixture({ prefix: 'atc-daemon-sources-git-' });

  const daemon = await startTestDaemon({
    prefix: 'atc-daemon-sources-',
    options: () => ({
      // The fixture's upstream is read over file URLs, so the file transport must be enabled.
      gitTransports: ['https', 'ssh', 'file'],
      adapter: buildMockAgentAdapter(),
      principals: null,
      sources: [buildGitSource('git')],
    }),
  });

  const probed = daemon.client.sendRequest('git.probe', { url: `${git.upstream}-missing` });

  await expect(probed).rejects.toMatchObject({ code: 'clone_failed', data: {} });
});

test("it refuses a GitHub probe git cannot read with the repository's other URL form", async () => {
  const daemon = await startTestDaemon({
    prefix: 'atc-daemon-sources-',
    options: (paths) => ({
      // The fixture's upstream is only reachable over file URLs.
      gitTransports: ['https', 'ssh', 'file'],
      adapter: buildMockAgentAdapter(),
      principals: null,
      sources: [
        buildGitHubSource({
          id: 'github',
          run: runCommand,
          bin: join(paths.directory, 'gh'),
          owner: null,
        }),
        buildGitSource('git'),
      ],
    }),
  });

  // The rewrite sends the https form to a path that does not exist, so no
  // request reaches GitHub.
  await writeFile(
    join(daemon.directory, 'gitconfig'),
    `[url "file://${join(daemon.directory, 'nowhere')}/"]\n\tinsteadOf = https://github.com/\n`,
  );

  updateEnv('GIT_CONFIG_GLOBAL', join(daemon.directory, 'gitconfig'));

  const probed = daemon.client.sendRequest('git.probe', { url: 'https://github.com/acme/app.git' });

  await expect(probed).rejects.toMatchObject({
    code: 'clone_failed',
    data: { alternates: ['git@github.com:acme/app.git'] },
  });
});

test('it refuses a probe of the owner/repo shorthand, which only a spawn expands', async () => {
  const daemon = await startTestDaemon({
    prefix: 'atc-daemon-sources-',
    options: (paths) => ({
      // The fixture's upstream is read over file URLs, so the file transport must be allowed.
      gitTransports: ['https', 'ssh', 'file'],
      adapter: buildMockAgentAdapter(),
      principals: null,
      sources: [
        buildGitHubSource({
          id: 'github',
          run: runCommand,
          bin: join(paths.directory, 'gh'),
          owner: null,
        }),
        buildGitSource('git'),
      ],
    }),
  });

  // A probe that expanded the shorthand would fail in git instead, because the rewrite sends the expanded form to a path that does not exist.
  await writeFile(
    join(daemon.directory, 'gitconfig'),
    `[url "file://${join(daemon.directory, 'nowhere')}/"]\n\tinsteadOf = https://github.com/\n`,
  );

  updateEnv('GIT_CONFIG_GLOBAL', join(daemon.directory, 'gitconfig'));

  const probed = daemon.client.sendRequest('git.probe', { url: 'acme/app' });

  await expect(probed).rejects.toMatchObject({ code: 'invalid_git_url', data: {} });
});

test('it refuses a GitHub probe with no alternates when the daemon offers no GitHub source', async () => {
  const daemon = await startTestDaemon({
    prefix: 'atc-daemon-sources-',
    options: () => ({
      gitTransports: ['https', 'ssh', 'file'],
      adapter: buildMockAgentAdapter(),
      principals: null,
      sources: [buildGitSource('git')],
    }),
  });

  await writeFile(
    join(daemon.directory, 'gitconfig'),
    `[url "file://${join(daemon.directory, 'nowhere')}/"]\n\tinsteadOf = https://github.com/\n`,
  );

  updateEnv('GIT_CONFIG_GLOBAL', join(daemon.directory, 'gitconfig'));

  const probed = daemon.client.sendRequest('git.probe', { url: 'https://github.com/acme/app.git' });

  await expect(probed).rejects.toMatchObject({ code: 'clone_failed', data: {} });
});
