import { expect, mock, test } from 'bun:test';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createGitFixture } from '@atc/core/test-utils/create-git-fixture';
import { getRecord } from '@atc/core/test-utils/get-record';
import { grantTraversal } from '@atc/core/test-utils/grant-traversal';
import { resolveUnprivilegedUser } from '@atc/core/test-utils/resolve-unprivileged-user';
import type { ExecutionProvider } from '@atc/plugin-api';
import { buildMockAgentAdapter } from '@atc/plugin-api/test-utils/build-mock-agent-adapter';
import { runLocalCommand } from '@atc/plugin-api/test-utils/run-local-command';
import { buildMockFleetEntry } from '@atc/store/test-utils/build-mock-fleet-entry';
import { openTestStateStore } from '@atc/store/test-utils/open-test-state-store';
import { toAgentSessionID, toSessionID } from '@atcx/contract';
import { AtcError } from '@atcx/contract/light';
import { registerTestCleanup, updateEnv, waitFor } from '@zgeoff/testing';
import { createStubBin } from '@zgeoff/testing/bin';
import { $ } from 'bun';
import invariant from 'tiny-invariant';
import { buildMockExecutionTarget } from '../test-utils/build-mock-execution-target';
import { buildStubDirProvider } from '../test-utils/build-stub-dir-provider';
import { buildStubMemoryProvider } from '../test-utils/build-stub-memory-provider';
import { startGitHTTPServer } from '../test-utils/start-git-http-server';
import { startTestDaemon } from '../test-utils/start-test-daemon';
import type { TestDaemonConfig } from '../test-utils/start-test-daemon';

async function setupTest() {
  const git = await createGitFixture({ prefix: 'atc-workspace-' });

  return {
    directory: git.directory,
    env: git.env,
    upstream: git.upstream,
    work: git.work,
    sha: git.sha,
    startDaemon: <const Config extends TestDaemonConfig>(config: Config) =>
      startTestDaemon<Config>({ prefix: 'atc-workspace-daemon-', ...config }),
  };
}

test('it materializes a path source at its pushed HEAD on the target and verifies it there', async () => {
  const ctx = await setupTest();
  const committed = await $`git show ${ctx.sha}:README.md`.env(ctx.env).cwd(ctx.work).text();

  const box = buildStubDirProvider();

  const daemon = await ctx.startDaemon({
    prefix: 'atc-workspace-daemon-',
    options: () => ({
      adapter: buildMockAgentAdapter(),
      gitTransports: ['https', 'ssh', 'http', 'file'],
      targets: [
        buildMockExecutionTarget({
          id: 'local',
          kind: 'local-pty',
          identity: 'test:local',
          provider: buildStubDirProvider({ kind: 'local-pty' }),
        }),
        buildMockExecutionTarget({
          id: 'box',
          kind: box.kind,
          identity: 'test:box',
          provider: box,
        }),
      ],
    }),
  });

  const destination = join(ctx.directory, 'box', 'ws');
  const before = Date.now();

  const spawned = await daemon.client.sendRequest('session.spawn', {
    cwd: destination,
    target: 'box',
    workspace: { kind: 'path', path: ctx.work },
  });

  const head = await $`git rev-parse HEAD`.env(ctx.env).cwd(destination).text();

  const session = getRecord(spawned, 'session');

  expect(session).toMatchObject({ cwd: destination, locator: { targetID: 'box' } });

  expect(session['workspace']).toStrictEqual({
    repoURL: ctx.upstream,
    sha: ctx.sha,
    ref: 'main',
    materializedAt: expect.toBeWithin(before, Date.now() + 1),
  });

  expect(head.trim()).toBe(ctx.sha);
  expect(readFileSync(join(destination, 'README.md'), 'utf8')).toBe(committed);
  expect(spawned).not.toContainKey('warnings');

  expect(box.calls).toStrictEqual([
    { op: 'run', argv: ['sh', '-c', expect.any(String), 'sh', destination], cwd: '/' },
    {
      op: 'run',
      argv: [
        'sh',
        '-c',
        expect.toStartWith('mkdir -p'),
        'sh',
        join(ctx.directory, 'box'),
        destination,
      ],
      cwd: '/',
    },
    { op: 'transfer', directory: destination, bytes: expect.toBeNumber() },
    {
      op: 'run',
      argv: [
        'env',
        '-u',
        'GIT_ALTERNATE_OBJECT_DIRECTORIES',
        '-u',
        'GIT_COMMON_DIR',
        '-u',
        'GIT_CONFIG',
        '-u',
        'GIT_CONFIG_COUNT',
        '-u',
        'GIT_CONFIG_PARAMETERS',
        '-u',
        'GIT_DIR',
        '-u',
        'GIT_GRAFT_FILE',
        '-u',
        'GIT_IMPLICIT_WORK_TREE',
        '-u',
        'GIT_INDEX_FILE',
        '-u',
        'GIT_NO_REPLACE_OBJECTS',
        '-u',
        'GIT_OBJECT_DIRECTORY',
        '-u',
        'GIT_PREFIX',
        '-u',
        'GIT_REPLACE_REF_BASE',
        '-u',
        'GIT_SHALLOW_FILE',
        '-u',
        'GIT_WORK_TREE',
        'sh',
        '-c',
        String.raw`git rev-parse --verify 'HEAD^{commit}' || exit 1; printf '\0'; exec git -c core.fsmonitor=false status --porcelain --untracked-files=no`,
      ],
      cwd: destination,
    },
  ]);
});

test('it verifies the target checkout itself when the daemon env points git at another repository', async () => {
  const ctx = await setupTest();

  // A git hook in a linked worktree exports GIT_DIR, and a daemon started
  // from one inherits it.
  const decoy = join(ctx.directory, 'decoy');

  await $`git init --quiet --template= --initial-branch=main ${decoy}`.env(ctx.env).quiet();

  await $`git -c user.name=atc -c user.email=atc@example.com commit --quiet --allow-empty -m decoy`
    .env(ctx.env)
    .cwd(decoy)
    .quiet();

  updateEnv('GIT_DIR', join(decoy, '.git'));

  const daemon = await ctx.startDaemon({
    prefix: 'atc-workspace-daemon-',
    options: () => ({
      adapter: buildMockAgentAdapter(),
      gitTransports: ['https', 'ssh', 'http', 'file'],
      targets: [
        buildMockExecutionTarget({
          id: 'local',
          kind: 'local-pty',
          identity: 'test:local',
          provider: buildStubDirProvider({ kind: 'local-pty' }),
        }),
        buildMockExecutionTarget({
          id: 'box',
          kind: 'fixture-dir',
          identity: 'test:box',
          provider: buildStubDirProvider(),
        }),
      ],
    }),
  });

  const spawned = await daemon.client.sendRequest('session.spawn', {
    cwd: join(ctx.directory, 'box', 'ws'),
    target: 'box',
    workspace: { kind: 'path', path: ctx.work },
  });

  expect(getRecord(spawned, 'session')['workspace']).toStrictEqual({
    repoURL: ctx.upstream,
    sha: ctx.sha,
    ref: 'main',
    materializedAt: expect.toBeNumber(),
  });
});

test('it fails the spawn when the target checkout has no commit at HEAD, and removes it', async () => {
  const ctx = await setupTest();

  const box = buildStubDirProvider({
    afterTransfer: async (directory) => {
      await writeFile(join(directory, '.git', 'HEAD'), 'ref: refs/heads/missing\n');
    },
  });

  const daemon = await ctx.startDaemon({
    prefix: 'atc-workspace-daemon-',
    options: () => ({
      adapter: buildMockAgentAdapter(),
      gitTransports: ['https', 'ssh', 'http', 'file'],
      targets: [
        buildMockExecutionTarget({
          id: 'local',
          kind: 'local-pty',
          identity: 'test:local',
          provider: buildStubDirProvider({ kind: 'local-pty' }),
        }),
        buildMockExecutionTarget({
          id: 'box',
          kind: box.kind,
          identity: 'test:box',
          provider: box,
        }),
      ],
    }),
  });

  const destination = join(ctx.directory, 'box', 'ws');

  const spawn = daemon.client.sendRequest('session.spawn', {
    cwd: destination,
    target: 'box',
    workspace: { kind: 'path', path: ctx.work },
  });

  await spawn.catch(() => null);

  await expect(spawn).rejects.toStrictEqual(
    new AtcError(
      'workspace_mismatch',
      `the checkout on target 'box' is at no commit, not ${ctx.sha}`,
      { phase: 'verifying', expected: ctx.sha, actual: null },
    ),
  );

  expect(existsSync(destination)).toBeFalse();
});

test('it fails the spawn when the target checkout lacks a tracked file, and removes it', async () => {
  const ctx = await setupTest();

  const box = buildStubDirProvider({
    afterTransfer: async (directory) => {
      await rm(join(directory, 'README.md'));
    },
  });

  const daemon = await ctx.startDaemon({
    prefix: 'atc-workspace-daemon-',
    options: () => ({
      adapter: buildMockAgentAdapter(),
      gitTransports: ['https', 'ssh', 'http', 'file'],
      targets: [
        buildMockExecutionTarget({
          id: 'local',
          kind: 'local-pty',
          identity: 'test:local',
          provider: buildStubDirProvider({ kind: 'local-pty' }),
        }),
        buildMockExecutionTarget({
          id: 'box',
          kind: box.kind,
          identity: 'test:box',
          provider: box,
        }),
      ],
    }),
  });

  const destination = join(ctx.directory, 'box', 'ws');

  const spawn = daemon.client.sendRequest('session.spawn', {
    cwd: destination,
    target: 'box',
    workspace: { kind: 'path', path: ctx.work },
  });

  await spawn.catch(() => null);

  const listed = await daemon.client.sendRequest('session.list');

  await expect(spawn).rejects.toStrictEqual(
    new AtcError(
      'workspace_mismatch',
      `the checkout on target 'box' does not match ${ctx.sha} in its tracked files:  D README.md`,
      { phase: 'verifying', expected: ctx.sha, actual: ctx.sha },
    ),
  );

  expect(listed).toStrictEqual({ sessions: [] });
  expect(existsSync(destination)).toBeFalse();
});

test('it removes only the directory it created when a symlink in the requested path changes before a rollback', async () => {
  const ctx = await setupTest();

  const safe = join(ctx.directory, 'safe');
  const busy = join(ctx.directory, 'busy');
  const alias = join(ctx.directory, 'alias');

  mkdirSync(safe);
  mkdirSync(join(busy, 'ws', 'inner'), { recursive: true });
  writeFileSync(join(busy, 'ws', 'inner', 'keep.txt'), 'kept\n');
  symlinkSync(safe, alias);

  const box = buildStubDirProvider({
    afterTransfer: async (directory) => {
      await rm(join(directory, 'README.md'));

      unlinkSync(alias);
      symlinkSync(busy, alias);
    },
  });

  const daemon = await ctx.startDaemon({
    prefix: 'atc-workspace-daemon-',
    options: () => ({
      adapter: buildMockAgentAdapter(),
      gitTransports: ['https', 'ssh', 'http', 'file'],
      targets: [
        buildMockExecutionTarget({
          id: 'local',
          kind: 'local-pty',
          identity: 'test:local',
          provider: buildStubDirProvider({ kind: 'local-pty' }),
        }),
        buildMockExecutionTarget({
          id: 'box',
          kind: box.kind,
          identity: 'test:box',
          provider: box,
        }),
      ],
    }),
  });

  const spawn = daemon.client.sendRequest('session.spawn', {
    cwd: join(alias, 'ws'),
    target: 'box',
    workspace: { kind: 'path', path: ctx.work },
  });

  await spawn.catch(() => null);

  await expect(spawn).rejects.toMatchObject({ code: 'workspace_mismatch' });

  expect(readFileSync(join(busy, 'ws', 'inner', 'keep.txt'), 'utf8')).toBe('kept\n');
  expect(existsSync(join(safe, 'ws'))).toBeFalse();
});

test('it records a ready workspace and lists it again on the session after a restart', async () => {
  const ctx = await setupTest();

  const daemon = await ctx.startDaemon({
    prefix: 'atc-workspace-daemon-',
    options: () => ({
      adapter: buildMockAgentAdapter(),
      gitTransports: ['https', 'ssh', 'http', 'file'],
      targets: [
        buildMockExecutionTarget({
          id: 'local',
          kind: 'local-pty',
          identity: 'test:local',
          provider: buildStubDirProvider({ kind: 'local-pty' }),
        }),
        buildMockExecutionTarget({
          id: 'box',
          kind: 'fixture-dir',
          identity: 'test:box',
          provider: buildStubDirProvider(),
        }),
      ],
    }),
  });

  const destination = join(ctx.directory, 'box', 'ws');

  const spawned = await daemon.client.sendRequest('session.spawn', {
    cwd: destination,
    target: 'box',
    workspace: { kind: 'path', path: ctx.work },
  });

  const workspace = getRecord(spawned, 'session')['workspace'];

  await daemon.restart(() => ({
    adapter: buildMockAgentAdapter(),
    gitTransports: ['https', 'ssh', 'http', 'file'],
    targets: [
      buildMockExecutionTarget({
        id: 'local',
        kind: 'local-pty',
        identity: 'test:local',
        provider: buildStubDirProvider({ kind: 'local-pty' }),
      }),
      buildMockExecutionTarget({
        id: 'box',
        kind: 'fixture-dir',
        identity: 'test:box',
        provider: buildStubDirProvider(),
      }),
    ],
  }));

  const restored = await daemon.client.sendRequest('fleet.list');

  expect(restored).toStrictEqual({
    fleet: [expect.objectContaining({ cwd: destination, target: 'box', workspace })],
  });
});

test('it refuses a path source whose HEAD was never pushed, transferring nothing', async () => {
  const ctx = await setupTest();

  const box = buildStubDirProvider();

  const daemon = await ctx.startDaemon({
    prefix: 'atc-workspace-daemon-',
    options: () => ({
      adapter: buildMockAgentAdapter(),
      gitTransports: ['https', 'ssh', 'http', 'file'],
      targets: [
        buildMockExecutionTarget({
          id: 'local',
          kind: 'local-pty',
          identity: 'test:local',
          provider: buildStubDirProvider({ kind: 'local-pty' }),
        }),
        buildMockExecutionTarget({
          id: 'box',
          kind: box.kind,
          identity: 'test:box',
          provider: box,
        }),
      ],
    }),
  });

  writeFileSync(join(ctx.work, 'README.md'), 'unpushed\n');

  await $`git commit --quiet -am unpushed`.env(ctx.env).cwd(ctx.work).quiet();

  const spawn = daemon.client.sendRequest('session.spawn', {
    cwd: join(ctx.directory, 'box', 'ws'),
    target: 'box',
    workspace: { kind: 'path', path: ctx.work },
  });

  await spawn.catch(() => null);

  const listed = await daemon.client.sendRequest('session.list');

  await expect(spawn).rejects.toMatchObject({
    code: 'unpushed_head',
    data: { phase: 'resolving' },
  });

  expect(box.calls).toStrictEqual([]);
  expect(listed).toStrictEqual({ sessions: [] });
});

test('it refuses a path source with uncommitted changes as workspace_dirty when dirt is refused', async () => {
  const ctx = await setupTest();

  const box = buildStubDirProvider();

  const daemon = await ctx.startDaemon({
    prefix: 'atc-workspace-daemon-',
    options: () => ({
      adapter: buildMockAgentAdapter(),
      gitTransports: ['https', 'ssh', 'http', 'file'],
      targets: [
        buildMockExecutionTarget({
          id: 'local',
          kind: 'local-pty',
          identity: 'test:local',
          provider: buildStubDirProvider({ kind: 'local-pty' }),
        }),
        buildMockExecutionTarget({
          id: 'box',
          kind: box.kind,
          identity: 'test:box',
          provider: box,
        }),
      ],
    }),
  });

  writeFileSync(join(ctx.work, 'README.md'), 'edited\n');

  const spawn = daemon.client.sendRequest('session.spawn', {
    cwd: join(ctx.directory, 'box', 'ws'),
    target: 'box',
    workspace: { kind: 'path', path: ctx.work, allowDirty: 'refuse' },
  });

  await spawn.catch(() => null);

  await expect(spawn).rejects.toMatchObject({ code: 'workspace_dirty' });

  expect(box.calls).toStrictEqual([]);
});

test('it materializes the committed HEAD of a dirty path source and leaves its changes behind', async () => {
  const ctx = await setupTest();
  const committed = await $`git show ${ctx.sha}:README.md`.env(ctx.env).cwd(ctx.work).text();

  const daemon = await ctx.startDaemon({
    prefix: 'atc-workspace-daemon-',
    options: () => ({
      adapter: buildMockAgentAdapter(),
      gitTransports: ['https', 'ssh', 'http', 'file'],
      targets: [
        buildMockExecutionTarget({
          id: 'local',
          kind: 'local-pty',
          identity: 'test:local',
          provider: buildStubDirProvider({ kind: 'local-pty' }),
        }),
        buildMockExecutionTarget({
          id: 'box',
          kind: 'fixture-dir',
          identity: 'test:box',
          provider: buildStubDirProvider(),
        }),
      ],
    }),
  });

  const destination = join(ctx.directory, 'box', 'ws');

  writeFileSync(join(ctx.work, 'README.md'), 'edited\n');
  writeFileSync(join(ctx.work, 'scratch.txt'), 'untracked\n');

  const before = await $`git status --porcelain`.env(ctx.env).cwd(ctx.work).text();

  const spawned = await daemon.client.sendRequest('session.spawn', {
    cwd: destination,
    target: 'box',
    workspace: { kind: 'path', path: ctx.work },
  });

  const session = getRecord(spawned, 'session');

  const after = await $`git status --porcelain`.env(ctx.env).cwd(ctx.work).text();
  const cloned = await $`git rev-parse HEAD`.env(ctx.env).cwd(destination).text();

  expect(session['workspace']).toStrictEqual({
    repoURL: ctx.upstream,
    sha: ctx.sha,
    ref: 'main',
    materializedAt: expect.toBeNumber(),
  });

  expect(cloned.trim()).toBe(ctx.sha);

  expect(spawned['warnings']).toStrictEqual([
    `cloned commit ${ctx.sha.slice(0, 12)}; left 2 uncommitted or untracked paths behind in ${ctx.work}`,
  ]);

  expect(readFileSync(join(destination, 'README.md'), 'utf8')).toBe(committed);
  expect(existsSync(join(destination, 'scratch.txt'))).toBeFalse();
  expect(after).toBe(before);
  expect(readFileSync(join(ctx.work, 'README.md'), 'utf8')).toBe('edited\n');
  expect(readFileSync(join(ctx.work, 'scratch.txt'), 'utf8')).toBe('untracked\n');
});

test('it materializes the committed HEAD of a dirty path source when dirt is allowed with a warning', async () => {
  const ctx = await setupTest();

  const daemon = await ctx.startDaemon({
    prefix: 'atc-workspace-daemon-',
    options: () => ({
      adapter: buildMockAgentAdapter(),
      gitTransports: ['https', 'ssh', 'http', 'file'],
      targets: [
        buildMockExecutionTarget({
          id: 'local',
          kind: 'local-pty',
          identity: 'test:local',
          provider: buildStubDirProvider({ kind: 'local-pty' }),
        }),
        buildMockExecutionTarget({
          id: 'box',
          kind: 'fixture-dir',
          identity: 'test:box',
          provider: buildStubDirProvider(),
        }),
      ],
    }),
  });

  const destination = join(ctx.directory, 'box', 'ws');

  writeFileSync(join(ctx.work, 'scratch.txt'), 'untracked\n');

  const spawned = await daemon.client.sendRequest('session.spawn', {
    cwd: destination,
    target: 'box',
    workspace: { kind: 'path', path: ctx.work, allowDirty: 'warn' },
  });

  expect(getRecord(spawned, 'session')['workspace']).toStrictEqual({
    repoURL: ctx.upstream,
    sha: ctx.sha,
    ref: 'main',
    materializedAt: expect.toBeNumber(),
  });

  expect(spawned['warnings']).toStrictEqual([
    `cloned commit ${ctx.sha.slice(0, 12)}; left 1 uncommitted or untracked path behind in ${ctx.work}`,
  ]);

  expect(existsSync(join(destination, 'scratch.txt'))).toBeFalse();
});

test('it refuses a dirty path source whose HEAD was never pushed, transferring nothing', async () => {
  const ctx = await setupTest();

  const box = buildStubDirProvider();

  const daemon = await ctx.startDaemon({
    prefix: 'atc-workspace-daemon-',
    options: () => ({
      adapter: buildMockAgentAdapter(),
      gitTransports: ['https', 'ssh', 'http', 'file'],
      targets: [
        buildMockExecutionTarget({
          id: 'local',
          kind: 'local-pty',
          identity: 'test:local',
          provider: buildStubDirProvider({ kind: 'local-pty' }),
        }),
        buildMockExecutionTarget({
          id: 'box',
          kind: box.kind,
          identity: 'test:box',
          provider: box,
        }),
      ],
    }),
  });

  writeFileSync(join(ctx.work, 'README.md'), 'unpushed\n');

  await $`git commit --quiet -am unpushed`.env(ctx.env).cwd(ctx.work).quiet();

  writeFileSync(join(ctx.work, 'scratch.txt'), 'untracked\n');

  const spawn = daemon.client.sendRequest('session.spawn', {
    cwd: join(ctx.directory, 'box', 'ws'),
    target: 'box',
    workspace: { kind: 'path', path: ctx.work },
  });

  await spawn.catch(() => null);

  await expect(spawn).rejects.toMatchObject({
    code: 'unpushed_head',
    data: { phase: 'resolving' },
  });

  expect(box.calls).toStrictEqual([]);
});

test('it refuses a path source that uses submodules, transferring nothing', async () => {
  const ctx = await setupTest();

  const box = buildStubDirProvider();

  const daemon = await ctx.startDaemon({
    prefix: 'atc-workspace-daemon-',
    options: () => ({
      adapter: buildMockAgentAdapter(),
      gitTransports: ['https', 'ssh', 'http', 'file'],
      targets: [
        buildMockExecutionTarget({
          id: 'local',
          kind: 'local-pty',
          identity: 'test:local',
          provider: buildStubDirProvider({ kind: 'local-pty' }),
        }),
        buildMockExecutionTarget({
          id: 'box',
          kind: box.kind,
          identity: 'test:box',
          provider: box,
        }),
      ],
    }),
  });

  await $`git update-index --add --cacheinfo 160000,${ctx.sha},vendor/lib`
    .env(ctx.env)
    .cwd(ctx.work)
    .quiet();

  await $`git commit --quiet -m submodule`.env(ctx.env).cwd(ctx.work).quiet();
  await $`git push --quiet origin main`.env(ctx.env).cwd(ctx.work).quiet();

  const spawn = daemon.client.sendRequest('session.spawn', {
    cwd: join(ctx.directory, 'box', 'ws'),
    target: 'box',
    workspace: { kind: 'path', path: ctx.work },
  });

  await spawn.catch(() => null);

  await expect(spawn).rejects.toMatchObject({ code: 'has_submodules' });

  expect(box.calls).toStrictEqual([]);
});

test('it refuses a git source that tracks LFS paths, transferring nothing and leaving no directory', async () => {
  const ctx = await setupTest();

  const box = buildStubDirProvider();

  const daemon = await ctx.startDaemon({
    prefix: 'atc-workspace-daemon-',
    options: () => ({
      adapter: buildMockAgentAdapter(),
      gitTransports: ['https', 'ssh', 'http', 'file'],
      targets: [
        buildMockExecutionTarget({
          id: 'local',
          kind: 'local-pty',
          identity: 'test:local',
          provider: buildStubDirProvider({ kind: 'local-pty' }),
        }),
        buildMockExecutionTarget({
          id: 'box',
          kind: box.kind,
          identity: 'test:box',
          provider: box,
        }),
      ],
    }),
  });

  const destination = join(ctx.directory, 'box', 'ws');

  writeFileSync(join(ctx.work, '.gitattributes'), '*.bin filter=lfs diff=lfs merge=lfs -text\n');
  writeFileSync(join(ctx.work, 'model.bin'), 'version https://git-lfs.github.com/spec/v1\n');

  await $`git add .gitattributes model.bin`.env(ctx.env).cwd(ctx.work).quiet();
  await $`git commit --quiet -m lfs`.env(ctx.env).cwd(ctx.work).quiet();
  await $`git push --quiet origin main`.env(ctx.env).cwd(ctx.work).quiet();

  const spawn = daemon.client.sendRequest('session.spawn', {
    cwd: destination,
    target: 'box',
    workspace: { kind: 'git', url: ctx.upstream, ref: 'main' },
  });

  await spawn.catch(() => null);

  await expect(spawn).rejects.toMatchObject({
    code: 'lfs_unsupported',
    data: { phase: 'cloning' },
  });

  expect(box.calls).not.toPartiallyContain({ op: 'transfer' });
  expect(existsSync(destination)).toBeFalse();
});

test('it refuses a path source whose git config rewrites its origin into a URL with a token', async () => {
  const ctx = await setupTest();

  const box = buildStubDirProvider();

  const daemon = await ctx.startDaemon({
    prefix: 'atc-workspace-daemon-',
    options: () => ({
      adapter: buildMockAgentAdapter(),
      gitTransports: ['https', 'ssh', 'http', 'file'],
      targets: [
        buildMockExecutionTarget({
          id: 'local',
          kind: 'local-pty',
          identity: 'test:local',
          provider: buildStubDirProvider({ kind: 'local-pty' }),
        }),
        buildMockExecutionTarget({
          id: 'box',
          kind: box.kind,
          identity: 'test:box',
          provider: box,
        }),
      ],
    }),
  });

  await $`git config ${`url.https://x-access-token:tok-1@example.com/.insteadOf`} ${ctx.upstream}`
    .env(ctx.env)
    .cwd(ctx.work)
    .quiet();

  const spawn = daemon.client.sendRequest('session.spawn', {
    cwd: join(ctx.directory, 'box', 'ws'),
    target: 'box',
    workspace: { kind: 'path', path: ctx.work },
  });

  await spawn.catch(() => null);

  await expect(spawn).rejects.toMatchObject({ code: 'credential_in_url' });

  expect(box.calls).toStrictEqual([]);
});

test('it refuses a path source whose git config rewrites its first of two origin URLs into one with a token', async () => {
  const ctx = await setupTest();

  const box = buildStubDirProvider();

  const daemon = await ctx.startDaemon({
    prefix: 'atc-workspace-daemon-',
    options: () => ({
      adapter: buildMockAgentAdapter(),
      gitTransports: ['https', 'ssh', 'http', 'file'],
      targets: [
        buildMockExecutionTarget({
          id: 'local',
          kind: 'local-pty',
          identity: 'test:local',
          provider: buildStubDirProvider({ kind: 'local-pty' }),
        }),
        buildMockExecutionTarget({
          id: 'box',
          kind: box.kind,
          identity: 'test:box',
          provider: box,
        }),
      ],
    }),
  });

  await $`git config ${`url.https://x-access-token:tok-1@example.com/.insteadOf`} ${ctx.upstream}`
    .env(ctx.env)
    .cwd(ctx.work)
    .quiet();

  await $`git config --add remote.origin.url https://example.invalid/other.git`
    .env(ctx.env)
    .cwd(ctx.work)
    .quiet();

  const spawn = daemon.client.sendRequest('session.spawn', {
    cwd: join(ctx.directory, 'box', 'ws'),
    target: 'box',
    workspace: { kind: 'path', path: ctx.work },
  });

  await spawn.catch(() => null);

  await expect(spawn).rejects.toMatchObject({ code: 'credential_in_url' });

  expect(box.calls).toStrictEqual([]);
});

test('it refuses a git source whose URL carries a token', async () => {
  const ctx = await setupTest();

  const box = buildStubDirProvider();

  const daemon = await ctx.startDaemon({
    prefix: 'atc-workspace-daemon-',
    options: () => ({
      adapter: buildMockAgentAdapter(),
      gitTransports: ['https', 'ssh', 'http', 'file'],
      targets: [
        buildMockExecutionTarget({
          id: 'local',
          kind: 'local-pty',
          identity: 'test:local',
          provider: buildStubDirProvider({ kind: 'local-pty' }),
        }),
        buildMockExecutionTarget({
          id: 'box',
          kind: box.kind,
          identity: 'test:box',
          provider: box,
        }),
      ],
    }),
  });

  const spawn = daemon.client.sendRequest('session.spawn', {
    cwd: join(daemon.directory, 'box', 'ws'),
    target: 'box',
    workspace: { kind: 'git', url: 'https://x-access-token:tok-1@example.com/r.git', ref: 'main' },
  });

  await spawn.catch(() => null);

  await expect(spawn).rejects.toMatchObject({ code: 'credential_in_url' });

  expect(box.calls).toStrictEqual([]);
});

test('it keeps a workspace credential out of every row, the session, the fleet, and the log', async () => {
  const ctx = await setupTest();

  const server = startGitHTTPServer(ctx.directory, ctx.env);

  const daemon = await ctx.startDaemon({
    prefix: 'atc-workspace-daemon-',
    options: () => ({
      adapter: buildMockAgentAdapter(),
      gitTransports: ['https', 'ssh', 'http', 'file'],
      gitCredentials: new Map([['ATC_TEST_WORKSPACE_TOKEN', [new URL(server.url).host]]]),
      targets: [
        buildMockExecutionTarget({
          id: 'local',
          kind: 'local-pty',
          identity: 'test:local',
          provider: buildStubDirProvider({ kind: 'local-pty' }),
        }),
        buildMockExecutionTarget({
          id: 'box',
          kind: 'fixture-dir',
          identity: 'test:box',
          provider: buildStubDirProvider(),
        }),
      ],
    }),
  });

  updateEnv('ATC_TEST_WORKSPACE_TOKEN', 'tok-7d1e5a');

  const spawned = await daemon.client.sendRequest('session.spawn', {
    cwd: join(ctx.directory, 'box', 'ws'),
    target: 'box',
    workspace: {
      kind: 'git',
      url: `${server.url}upstream.git`,
      ref: 'main',
      credentialRef: { kind: 'env', name: 'ATC_TEST_WORKSPACE_TOKEN' },
    },
  });

  const fleet = await daemon.client.sendRequest('fleet.list');

  const state = readdirSync(daemon.directory).filter((name) => name.startsWith('state.db'));
  const stored = state.map((name) => readFileSync(join(daemon.directory, name)).toString('latin1'));

  expect(state).not.toBeEmpty();
  expect(stored).toSatisfyAll((bytes: string) => !bytes.includes('tok-7d1e5a'));
  expect(JSON.stringify(spawned)).not.toInclude('tok-7d1e5a');
  expect(JSON.stringify(fleet)).not.toInclude('tok-7d1e5a');
  expect(daemon.logs).toSatisfyAll((line: string) => !line.includes('tok-7d1e5a'));
});

test("it keeps a workspace credential out of a refusal that carries git's error, its log line, and every row", async () => {
  const ctx = await setupTest();

  const server = startGitHTTPServer(ctx.directory, ctx.env);

  const daemon = await ctx.startDaemon({
    prefix: 'atc-workspace-daemon-',
    options: () => ({
      adapter: buildMockAgentAdapter(),
      gitTransports: ['https', 'ssh', 'http', 'file'],
      gitCredentials: new Map([['ATC_TEST_WORKSPACE_TOKEN', [new URL(server.url).host]]]),
      targets: [
        buildMockExecutionTarget({
          id: 'local',
          kind: 'local-pty',
          identity: 'test:local',
          provider: buildStubDirProvider({ kind: 'local-pty' }),
        }),
        buildMockExecutionTarget({
          id: 'box',
          kind: 'fixture-dir',
          identity: 'test:box',
          provider: buildStubDirProvider(),
        }),
      ],
    }),
  });

  updateEnv('ATC_TEST_WORKSPACE_TOKEN', 'tok-7d1e5a');

  // A ref spelled as the token makes git's own refusal carry it.
  const spawn = daemon.client.sendRequest('session.spawn', {
    cwd: join(ctx.directory, 'box', 'ws'),
    target: 'box',
    workspace: {
      kind: 'git',
      url: `${server.url}upstream.git`,
      ref: 'tok-7d1e5a',
      credentialRef: { kind: 'env', name: 'ATC_TEST_WORKSPACE_TOKEN' },
    },
  });

  await spawn.catch(() => null);

  const state = readdirSync(daemon.directory).filter((name) => name.startsWith('state.db'));
  const stored = state.map((name) => readFileSync(join(daemon.directory, name)).toString('latin1'));

  await expect(spawn).rejects.toStrictEqual(
    new AtcError('ref_not_found', "origin has no branch or tag '[credential]'", {
      phase: 'cloning',
    }),
  );

  expect(state).not.toBeEmpty();
  expect(stored).toSatisfyAll((bytes: string) => !bytes.includes('tok-7d1e5a'));
  expect(daemon.logs).not.toBeEmpty();
  expect(daemon.logs).toSatisfyAll((line: string) => !line.includes('tok-7d1e5a'));
});

test('it clones with the workspace credential and starts the harness without it or the askpass context', async () => {
  const ctx = await setupTest();

  const server = startGitHTTPServer(ctx.directory, ctx.env);

  updateEnv('ATC_TEST_WORKSPACE_CRED', 'fixture-not-a-secret');
  updateEnv('GIT_ASKPASS', '/fixture/askpass');
  updateEnv('ATC_GIT_ASKPASS_SECRET', 'fixture-not-a-secret');

  const box = buildStubDirProvider();

  const daemon = await ctx.startDaemon({
    prefix: 'atc-workspace-daemon-',
    options: () => ({
      adapter: buildMockAgentAdapter(),
      gitTransports: ['https', 'ssh', 'http', 'file'],
      gitCredentials: new Map([['ATC_TEST_WORKSPACE_CRED', [new URL(server.url).host]]]),
      targets: [
        buildMockExecutionTarget({
          id: 'local',
          kind: 'local-pty',
          identity: 'test:local',
          provider: buildStubDirProvider({ kind: 'local-pty' }),
        }),
        buildMockExecutionTarget({
          id: 'box',
          kind: box.kind,
          identity: 'test:box',
          provider: box,
        }),
      ],
    }),
  });

  const destination = join(ctx.directory, 'box', 'ws');
  const url = `${server.url}upstream.git`;

  await daemon.client.sendRequest('session.spawn', {
    cwd: destination,
    target: 'box',
    workspace: {
      kind: 'git',
      url,
      ref: 'main',
      credentialRef: { kind: 'env', name: 'ATC_TEST_WORKSPACE_CRED' },
    },
  });

  const [harness] = box.harnesses;

  invariant(harness !== undefined, 'the spawn started no harness');

  const tree = await $`grep -rl fixture-not-a-secret ${destination}`.nothrow().quiet().text();
  const origin = await $`git config --get remote.origin.url`.env(ctx.env).cwd(destination).text();

  expect(server.authorizations).not.toBeEmpty();

  expect(server.authorizations).toSatisfyAll(
    (header: string) =>
      header === `Basic ${Buffer.from('x-access-token:fixture-not-a-secret').toString('base64')}`,
  );

  expect(harness.env).not.toContainAnyKeys([
    'ATC_TEST_WORKSPACE_CRED',
    'GIT_ASKPASS',
    'ATC_GIT_ASKPASS_SECRET',
  ]);

  expect(harness.env).toContainKey('ATC_SESSION_ID');
  expect(tree).toBe('');
  expect(origin.trim()).toBe(url);
});

test('it starts a revived harness after a restart without the workspace credential', async () => {
  const ctx = await setupTest();

  const destination = join(ctx.directory, 'box', 'ws');

  updateEnv('ATC_TEST_WORKSPACE_CRED', 'fixture-not-a-secret');
  mkdirSync(destination, { recursive: true });

  const box = buildStubDirProvider();

  const daemon = await ctx.startDaemon({
    prefix: 'atc-workspace-daemon-',
    options: async (paths) => {
      const store = await openTestStateStore(paths.dbPath);

      const stopStore = registerTestCleanup(() => store.stop());

      await store.createMaterialization(
        {
          sessionID: toSessionID('s-ws'),
          target: 'box',
          directory: destination,
          sourceKind: 'git',
          withheldEnv: ['ATC_TEST_WORKSPACE_CRED', 'GIT_ASKPASS', 'ATC_GIT_ASKPASS_SECRET'],
        },
        1000,
      );

      await store.updateMaterialization(
        toSessionID('s-ws'),
        { phase: 'ready', repoURL: ctx.upstream, sha: 'a'.repeat(40), materializedAt: 1000 },
        1000,
      );

      await store.writeFleet([
        buildMockFleetEntry({
          sessionID: toSessionID('s-ws'),
          cwd: destination,
          agentSessionID: toAgentSessionID('agent-ws'),
          target: 'box',
          targetIdentity: 'test:box',
        }),
      ]);

      await stopStore();

      return {
        adapter: buildMockAgentAdapter(),
        gitTransports: ['https', 'ssh', 'http', 'file'],
        targets: [
          buildMockExecutionTarget({
            id: 'local',
            kind: 'local-pty',
            identity: 'test:local',
            provider: buildStubDirProvider({ kind: 'local-pty' }),
          }),
          buildMockExecutionTarget({
            id: 'box',
            kind: box.kind,
            identity: 'test:box',
            provider: box,
          }),
        ],
      };
    },
  });

  await daemon.client.sendRequest('fleet.restore', { cols: 80, rows: 24 });

  const harness = await waitFor(() => {
    const [revived] = box.harnesses;

    invariant(revived !== undefined, 'no harness revived yet');

    return revived;
  });

  expect(harness.cwd).toBe(destination);
  expect(harness.env).not.toContainKey('ATC_TEST_WORKSPACE_CRED');
});

test('it fails the spawn when the target checkout is not at the pinned commit, and removes it', async () => {
  const ctx = await setupTest();
  const parent = await $`git rev-parse HEAD`.env(ctx.env).cwd(ctx.work).text();

  writeFileSync(join(ctx.work, 'README.md'), 'second\n');

  await $`git commit --quiet -am second`.env(ctx.env).cwd(ctx.work).quiet();
  await $`git push --quiet origin main`.env(ctx.env).cwd(ctx.work).quiet();

  const pinned = await $`git rev-parse HEAD`.env(ctx.env).cwd(ctx.work).text();

  const box = buildStubDirProvider({
    afterTransfer: async (directory) => {
      await Bun.write(join(directory, '.git', 'HEAD'), parent);
    },
  });

  const daemon = await ctx.startDaemon({
    prefix: 'atc-workspace-daemon-',
    options: () => ({
      adapter: buildMockAgentAdapter(),
      gitTransports: ['https', 'ssh', 'http', 'file'],
      targets: [
        buildMockExecutionTarget({
          id: 'local',
          kind: 'local-pty',
          identity: 'test:local',
          provider: buildStubDirProvider({ kind: 'local-pty' }),
        }),
        buildMockExecutionTarget({
          id: 'box',
          kind: box.kind,
          identity: 'test:box',
          provider: box,
        }),
      ],
    }),
  });

  const destination = join(ctx.directory, 'box', 'ws');

  const spawn = daemon.client.sendRequest('session.spawn', {
    cwd: destination,
    target: 'box',
    workspace: { kind: 'git', url: ctx.upstream, sha: pinned.trim() },
  });

  await spawn.catch(() => null);

  const listed = await daemon.client.sendRequest('session.list');
  const store = await openTestStateStore(daemon.dbPath);

  registerTestCleanup(() => store.stop());

  const materializations = await store.readMaterializations();

  const rows = materializations.map((row) => ({
    phase: row.phase,
    errorCode: row.errorCode,
    sha: row.sha,
  }));

  await expect(spawn).rejects.toMatchObject({
    code: 'workspace_mismatch',
    data: { phase: 'verifying', expected: pinned.trim(), actual: parent.trim() },
  });

  expect(listed).toStrictEqual({ sessions: [] });
  expect(existsSync(destination)).toBeFalse();

  expect(rows).toStrictEqual([
    { phase: 'failed', errorCode: 'workspace_mismatch', sha: pinned.trim() },
  ]);
});

test.each([['transfer'], ['run']] as const)(
  'it refuses a workspace on a target whose provider cannot %s before any git command runs',
  async (capability) => {
    const ctx = await setupTest();

    const box = buildStubDirProvider({ lacking: [capability] });

    const daemon = await ctx.startDaemon({
      prefix: 'atc-workspace-daemon-',
      options: () => ({
        adapter: buildMockAgentAdapter(),
        gitTransports: ['https', 'ssh', 'http', 'file'],
        targets: [
          buildMockExecutionTarget({
            id: 'local',
            kind: 'local-pty',
            identity: 'test:local',
            provider: buildStubDirProvider({ kind: 'local-pty' }),
          }),
          buildMockExecutionTarget({
            id: 'box',
            kind: box.kind,
            identity: 'test:box',
            provider: box,
          }),
        ],
      }),
    });

    writeFileSync(join(ctx.work, 'README.md'), 'edited\n');

    const spawn = daemon.client.sendRequest('session.spawn', {
      cwd: join(ctx.directory, 'box', 'ws'),
      target: 'box',
      workspace: { kind: 'path', path: ctx.work, allowDirty: 'refuse' },
    });

    await spawn.catch(() => null);

    const store = await openTestStateStore(daemon.dbPath);

    registerTestCleanup(() => store.stop());

    const rows = await store.readMaterializations();

    await expect(spawn).rejects.toMatchObject({
      code: 'unsupported_operation',
      data: { provider: 'fixture-dir', capability },
    });

    expect(box.calls).toStrictEqual([]);
    expect(rows).toStrictEqual([]);
  },
);

test('it fails a materialization that a restart interrupts and lists no session for it', async () => {
  const ctx = await setupTest();

  const held = Promise.withResolvers<undefined>();
  const box = buildStubDirProvider({ afterTransfer: () => held.promise });

  const daemon = await ctx.startDaemon({
    prefix: 'atc-workspace-daemon-',
    options: () => ({
      adapter: buildMockAgentAdapter(),
      gitTransports: ['https', 'ssh', 'http', 'file'],
      targets: [
        buildMockExecutionTarget({
          id: 'local',
          kind: 'local-pty',
          identity: 'test:local',
          provider: buildStubDirProvider({ kind: 'local-pty' }),
        }),
        buildMockExecutionTarget({
          id: 'box',
          kind: box.kind,
          identity: 'test:box',
          provider: box,
        }),
      ],
    }),
  });

  registerTestCleanup(() => {
    held.resolve(undefined);
  });

  // The restart ends the spawn's connection, so its answer never comes.
  const spawn = Promise.allSettled([
    daemon.client.sendRequest('session.spawn', {
      cwd: join(ctx.directory, 'box', 'ws'),
      target: 'box',
      workspace: { kind: 'path', path: ctx.work },
    }),
  ]);

  await waitFor(() => {
    expect(box.calls).toPartiallyContain({ op: 'transfer' });
  });

  await daemon.restart(() => ({
    adapter: buildMockAgentAdapter(),
    gitTransports: ['https', 'ssh', 'http', 'file'],
    targets: [
      buildMockExecutionTarget({
        id: 'local',
        kind: 'local-pty',
        identity: 'test:local',
        provider: buildStubDirProvider({ kind: 'local-pty' }),
      }),
      buildMockExecutionTarget({
        id: 'box',
        kind: 'fixture-dir',
        identity: 'test:box',
        provider: buildStubDirProvider(),
      }),
    ],
  }));

  await spawn;

  const listed = await daemon.client.sendRequest('session.list');
  const store = await openTestStateStore(daemon.dbPath);

  registerTestCleanup(() => store.stop());

  const materializations = await store.readMaterializations();

  const rows = materializations.map((row) => ({ phase: row.phase, errorCode: row.errorCode }));

  expect(listed).toStrictEqual({ sessions: [] });
  expect(rows).toStrictEqual([{ phase: 'failed', errorCode: 'workspace_interrupted' }]);
});

test("it logs the failure of an interrupted materialization that resumes into the stopped daemon's closed store", async () => {
  const ctx = await setupTest();

  const held = Promise.withResolvers<undefined>();
  const box = buildStubDirProvider({ afterTransfer: () => held.promise });

  const daemon = await ctx.startDaemon({
    prefix: 'atc-workspace-daemon-',
    options: () => ({
      adapter: buildMockAgentAdapter(),
      gitTransports: ['https', 'ssh', 'http', 'file'],
      targets: [
        buildMockExecutionTarget({
          id: 'local',
          kind: 'local-pty',
          identity: 'test:local',
          provider: buildStubDirProvider({ kind: 'local-pty' }),
        }),
        buildMockExecutionTarget({
          id: 'box',
          kind: box.kind,
          identity: 'test:box',
          provider: box,
        }),
      ],
    }),
  });

  const releaseTransfer = registerTestCleanup(() => {
    held.resolve(undefined);
  });

  // The restart ends the spawn's connection, so its answer never comes.
  const spawn = Promise.allSettled([
    daemon.client.sendRequest('session.spawn', {
      cwd: join(ctx.directory, 'box', 'ws'),
      target: 'box',
      workspace: { kind: 'path', path: ctx.work },
    }),
  ]);

  await waitFor(() => {
    expect(box.calls).toPartiallyContain({ op: 'transfer' });
  });

  await daemon.restart(() => ({
    adapter: buildMockAgentAdapter(),
    gitTransports: ['https', 'ssh', 'http', 'file'],
    targets: [
      buildMockExecutionTarget({
        id: 'local',
        kind: 'local-pty',
        identity: 'test:local',
        provider: buildStubDirProvider({ kind: 'local-pty' }),
      }),
      buildMockExecutionTarget({
        id: 'box',
        kind: 'fixture-dir',
        identity: 'test:box',
        provider: buildStubDirProvider(),
      }),
    ],
  }));

  await spawn;

  releaseTransfer();

  await waitFor(() => {
    expect(daemon.logs).toSatisfyAny((line: string) => line.includes('failed while transferring'));
  });
});

test('it refuses to materialize under a parent it cannot create, with the cause', async () => {
  const ctx = await setupTest();

  const box = buildStubDirProvider();

  const daemon = await ctx.startDaemon({
    prefix: 'atc-workspace-daemon-',
    options: () => ({
      adapter: buildMockAgentAdapter(),
      gitTransports: ['https', 'ssh', 'http', 'file'],
      targets: [
        buildMockExecutionTarget({
          id: 'local',
          kind: 'local-pty',
          identity: 'test:local',
          provider: buildStubDirProvider({ kind: 'local-pty' }),
        }),
        buildMockExecutionTarget({
          id: 'box',
          kind: box.kind,
          identity: 'test:box',
          provider: box,
        }),
      ],
    }),
  });

  writeFileSync(join(ctx.directory, 'blocked'), 'a file\n');

  const parent = join(ctx.directory, 'blocked', 'box');

  const spawn = daemon.client.sendRequest('session.spawn', {
    cwd: join(parent, 'ws'),
    target: 'box',
    workspace: { kind: 'path', path: ctx.work },
  });

  await spawn.catch(() => null);

  await expect(spawn).rejects.toMatchObject({
    code: 'transfer_failed',
    message: expect.toStartWith(`cannot create ${parent} on target 'box': `),
    data: { phase: 'resolving', directory: join(parent, 'ws') },
  });

  expect(box.calls).not.toPartiallyContain({ op: 'transfer' });
});

test('it refuses to materialize where a dangling symlink stands and leaves it as it was', async () => {
  const ctx = await setupTest();

  const box = buildStubDirProvider();

  const daemon = await ctx.startDaemon({
    prefix: 'atc-workspace-daemon-',
    options: () => ({
      adapter: buildMockAgentAdapter(),
      gitTransports: ['https', 'ssh', 'http', 'file'],
      targets: [
        buildMockExecutionTarget({
          id: 'local',
          kind: 'local-pty',
          identity: 'test:local',
          provider: buildStubDirProvider({ kind: 'local-pty' }),
        }),
        buildMockExecutionTarget({
          id: 'box',
          kind: box.kind,
          identity: 'test:box',
          provider: box,
        }),
      ],
    }),
  });

  const destination = join(ctx.directory, 'box', 'ws');

  mkdirSync(join(ctx.directory, 'box'));
  symlinkSync(join(ctx.directory, 'missing'), destination);

  const spawn = daemon.client.sendRequest('session.spawn', {
    cwd: destination,
    target: 'box',
    workspace: { kind: 'path', path: ctx.work },
  });

  await spawn.catch(() => null);

  await expect(spawn).rejects.toMatchObject({
    code: 'workspace_exists',
    data: { directory: destination },
  });

  expect(box.calls).not.toPartiallyContain({ op: 'transfer' });
  expect(readlinkSync(destination)).toBe(join(ctx.directory, 'missing'));
});

test('it refuses to materialize into a directory that already exists and leaves it as it was', async () => {
  const ctx = await setupTest();

  const box = buildStubDirProvider();

  const daemon = await ctx.startDaemon({
    prefix: 'atc-workspace-daemon-',
    options: () => ({
      adapter: buildMockAgentAdapter(),
      gitTransports: ['https', 'ssh', 'http', 'file'],
      targets: [
        buildMockExecutionTarget({
          id: 'local',
          kind: 'local-pty',
          identity: 'test:local',
          provider: buildStubDirProvider({ kind: 'local-pty' }),
        }),
        buildMockExecutionTarget({
          id: 'box',
          kind: box.kind,
          identity: 'test:box',
          provider: box,
        }),
      ],
    }),
  });

  const destination = join(ctx.directory, 'box', 'ws');

  mkdirSync(destination, { recursive: true });
  writeFileSync(join(destination, 'mine.txt'), 'keep\n');

  const spawn = daemon.client.sendRequest('session.spawn', {
    cwd: destination,
    target: 'box',
    workspace: { kind: 'path', path: ctx.work },
  });

  await spawn.catch(() => null);

  await expect(spawn).rejects.toMatchObject({
    code: 'workspace_exists',
    data: { directory: destination },
  });

  expect(box.calls).not.toPartiallyContain({ op: 'transfer' });
  expect(readdirSync(destination)).toStrictEqual(['mine.txt']);
  expect(readFileSync(join(destination, 'mine.txt'), 'utf8')).toBe('keep\n');
});

test('it removes the checkout it created and keeps the files beside it when its harness fails to start', async () => {
  const ctx = await setupTest();

  const box = buildStubDirProvider({
    onSpawn: () => {
      throw new AtcError('host_unavailable', 'the harness could not start');
    },
  });

  const daemon = await ctx.startDaemon({
    prefix: 'atc-workspace-daemon-',
    options: () => ({
      adapter: buildMockAgentAdapter(),
      gitTransports: ['https', 'ssh', 'http', 'file'],
      targets: [
        buildMockExecutionTarget({
          id: 'local',
          kind: 'local-pty',
          identity: 'test:local',
          provider: buildStubDirProvider({ kind: 'local-pty' }),
        }),
        buildMockExecutionTarget({
          id: 'box',
          kind: box.kind,
          identity: 'test:box',
          provider: box,
        }),
      ],
    }),
  });

  mkdirSync(join(ctx.directory, 'box'));
  writeFileSync(join(ctx.directory, 'box', 'beside.txt'), 'kept\n');

  const spawn = daemon.client.sendRequest('session.spawn', {
    cwd: join(ctx.directory, 'box', 'ws'),
    target: 'box',
    workspace: { kind: 'path', path: ctx.work },
  });

  await spawn.catch(() => null);

  await expect(spawn).rejects.toMatchObject({ code: 'host_unavailable' });

  expect(readdirSync(join(ctx.directory, 'box'))).toStrictEqual(['beside.txt']);
  expect(readFileSync(join(ctx.directory, 'box', 'beside.txt'), 'utf8')).toBe('kept\n');
});

test('it spawns a retry into the directory a harness that failed to start left', async () => {
  const ctx = await setupTest();
  const committed = await $`git show ${ctx.sha}:README.md`.env(ctx.env).cwd(ctx.work).text();

  const box = buildStubDirProvider({
    onSpawn: mock(() => {}).mockImplementationOnce(() => {
      throw new AtcError('host_unavailable', 'the harness could not start');
    }),
  });

  const daemon = await ctx.startDaemon({
    prefix: 'atc-workspace-daemon-',
    options: () => ({
      adapter: buildMockAgentAdapter(),
      gitTransports: ['https', 'ssh', 'http', 'file'],
      targets: [
        buildMockExecutionTarget({
          id: 'local',
          kind: 'local-pty',
          identity: 'test:local',
          provider: buildStubDirProvider({ kind: 'local-pty' }),
        }),
        buildMockExecutionTarget({
          id: 'box',
          kind: box.kind,
          identity: 'test:box',
          provider: box,
        }),
      ],
    }),
  });

  const failed = daemon.client.sendRequest('session.spawn', {
    cwd: join(ctx.directory, 'box', 'ws'),
    target: 'box',
    workspace: { kind: 'path', path: ctx.work },
  });

  await Promise.allSettled([failed]);

  const retried = await daemon.client.sendRequest('session.spawn', {
    cwd: join(ctx.directory, 'box', 'ws'),
    target: 'box',
    workspace: { kind: 'path', path: ctx.work },
  });

  await expect(failed).rejects.toMatchObject({ code: 'host_unavailable' });

  expect(getRecord(retried, 'session')['alive']).toBeTrue();
  expect(readFileSync(join(ctx.directory, 'box', 'ws', 'README.md'), 'utf8')).toBe(committed);
});

test.each([
  ['the same target', 'box'],
  ['another target on the same machine', 'local'],
] as const)(
  'it keeps a checkout that a session on %s runs inside when its spawn fails on a target without hosts',
  async (_where, insideTarget) => {
    const ctx = await setupTest();

    const transferred = Promise.withResolvers<void>();
    const released = Promise.withResolvers<void>();

    const box = buildStubDirProvider({
      afterTransfer: async (directory) => {
        unlinkSync(join(directory, 'README.md'));

        transferred.resolve();

        await released.promise;
      },
    });

    const daemon = await ctx.startDaemon({
      prefix: 'atc-workspace-daemon-',
      options: () => ({
        adapter: buildMockAgentAdapter(),
        gitTransports: ['https', 'ssh', 'http', 'file'],
        targets: [
          buildMockExecutionTarget({
            id: 'local',
            kind: 'local-pty',
            identity: 'test:local',
            provider: buildStubDirProvider({ kind: 'local-pty' }),
          }),
          buildMockExecutionTarget({
            id: 'box',
            kind: box.kind,
            identity: 'test:box',
            provider: box,
          }),
        ],
      }),
    });

    // The held transfer is released before the daemon stops and its
    // directories go.
    const releaseTransfer = registerTestCleanup(() => {
      released.resolve();
    });

    const destination = join(ctx.directory, 'box', 'ws');

    const spawn = daemon.client.sendRequest('session.spawn', {
      cwd: destination,
      target: 'box',
      workspace: { kind: 'path', path: ctx.work },
    });

    await transferred.promise;

    mkdirSync(join(destination, 'inner'));
    writeFileSync(join(destination, 'inner', 'mine.txt'), 'kept\n');

    const inside = await daemon.client.sendRequest('session.spawn', {
      cwd: join(destination, 'inner'),
      target: insideTarget,
    });

    releaseTransfer();

    await spawn.catch(() => null);

    await expect(spawn).rejects.toMatchObject({
      code: 'workspace_mismatch',
      data: { leftDir: destination },
    });

    expect(readFileSync(join(destination, 'inner', 'mine.txt'), 'utf8')).toBe('kept\n');
    expect(getRecord(inside, 'session')['alive']).toBe(true);
  },
);

test.each([
  ['inside', ['box', 'ws', 'inner'], 'local'],
  ['around', ['box'], 'box'],
] as const)(
  'it refuses a local spawn %s a checkout that a failed workspace spawn removes on a target without hosts',
  async (_where, segments, spawnTarget) => {
    const ctx = await setupTest();

    const removing = Promise.withResolvers<void>();
    const released = Promise.withResolvers<void>();

    const host = buildStubDirProvider({
      afterTransfer: (directory) => {
        unlinkSync(join(directory, 'README.md'));

        return Promise.resolve();
      },
    });

    const box: ExecutionProvider = {
      kind: host.kind,
      remote: host.remote,
      capabilities: host.capabilities,
      prepareHost: host.prepareHost,
      spawnHarness: host.spawnHarness,
      transferArchive: host.transferArchive,
      runCommand: async (spec) => {
        if (spec.argv.at(-1)?.endsWith('\nx') === true) {
          removing.resolve();

          await released.promise;
        }

        return host.runCommand(spec);
      },
      suspendHost: host.suspendHost,
      destroyHost: host.destroyHost,
      dispose: host.dispose,
    };

    const daemon = await ctx.startDaemon({
      prefix: 'atc-workspace-daemon-',
      options: () => ({
        adapter: buildMockAgentAdapter(),
        gitTransports: ['https', 'ssh', 'http', 'file'],
        targets: [
          buildMockExecutionTarget({
            id: 'local',
            kind: 'local-pty',
            identity: 'test:local',
            provider: buildStubDirProvider({ kind: 'local-pty' }),
          }),
          buildMockExecutionTarget({
            id: 'box',
            kind: box.kind,
            identity: 'test:box',
            provider: box,
          }),
        ],
      }),
    });

    // The held removal must be released before the daemon stops and its directories go.
    const releaseRemoval = registerTestCleanup(() => {
      released.resolve();
    });

    mkdirSync(join(ctx.directory, 'box'));
    writeFileSync(join(ctx.directory, 'box', 'beside.txt'), 'kept\n');

    const spawn = daemon.client.sendRequest('session.spawn', {
      cwd: join(ctx.directory, 'box', 'ws'),
      target: 'box',
      workspace: { kind: 'path', path: ctx.work },
    });

    await removing.promise;

    const cwd = join(ctx.directory, ...segments);

    mkdirSync(cwd, { recursive: true });

    const local = daemon.client.sendRequest('session.spawn', { cwd, target: spawnTarget });

    await local.catch(() => null);

    releaseRemoval();

    await spawn.catch(() => null);

    await expect(local).rejects.toMatchObject({
      code: 'workspace_overlap',
      data: { directory: cwd },
    });

    await expect(spawn).rejects.toMatchObject({ code: 'workspace_mismatch' });

    expect(readdirSync(join(ctx.directory, 'box'))).toStrictEqual(['beside.txt']);
    expect(readFileSync(join(ctx.directory, 'box', 'beside.txt'), 'utf8')).toBe('kept\n');
  },
);

test('it refuses a local spawn through a symlink into a checkout that a failed workspace spawn removes on a target without hosts', async () => {
  const ctx = await setupTest();

  const removing = Promise.withResolvers<void>();
  const released = Promise.withResolvers<void>();

  const host = buildStubDirProvider({
    afterTransfer: (directory) => {
      unlinkSync(join(directory, 'README.md'));

      return Promise.resolve();
    },
  });

  const box: ExecutionProvider = {
    kind: host.kind,
    remote: host.remote,
    capabilities: host.capabilities,
    prepareHost: host.prepareHost,
    spawnHarness: host.spawnHarness,
    transferArchive: host.transferArchive,
    runCommand: async (spec) => {
      if (spec.argv.at(-1)?.endsWith('\nx') === true) {
        removing.resolve();

        await released.promise;
      }

      return host.runCommand(spec);
    },
    suspendHost: host.suspendHost,
    destroyHost: host.destroyHost,
    dispose: host.dispose,
  };

  const daemon = await ctx.startDaemon({
    prefix: 'atc-workspace-daemon-',
    options: () => ({
      adapter: buildMockAgentAdapter(),
      gitTransports: ['https', 'ssh', 'http', 'file'],
      targets: [
        buildMockExecutionTarget({
          id: 'local',
          kind: 'local-pty',
          identity: 'test:local',
          provider: buildStubDirProvider({ kind: 'local-pty' }),
        }),
        buildMockExecutionTarget({
          id: 'box',
          kind: box.kind,
          identity: 'test:box',
          provider: box,
        }),
      ],
    }),
  });

  const releaseRemoval = registerTestCleanup(() => {
    released.resolve();
  });

  const destination = join(ctx.directory, 'box', 'ws');

  const spawn = daemon.client.sendRequest('session.spawn', {
    cwd: destination,
    target: 'box',
    workspace: { kind: 'path', path: ctx.work },
  });

  await removing.promise;

  mkdirSync(join(destination, 'inner'));
  symlinkSync(join(destination, 'inner'), join(ctx.directory, 'link'));

  const local = daemon.client.sendRequest('session.spawn', {
    cwd: join(ctx.directory, 'link'),
    target: 'local',
  });

  await local.catch(() => null);

  releaseRemoval();

  await spawn.catch(() => null);

  await expect(local).rejects.toMatchObject({
    code: 'workspace_overlap',
    data: { directory: join(ctx.directory, 'link') },
  });

  await expect(spawn).rejects.toMatchObject({ code: 'workspace_mismatch' });

  expect(existsSync(destination)).toBeFalse();
});

test('it starts a local spawn beside a checkout that a failed workspace spawn removes on a target without hosts', async () => {
  const ctx = await setupTest();

  const removing = Promise.withResolvers<void>();
  const released = Promise.withResolvers<void>();

  const host = buildStubDirProvider({
    afterTransfer: (directory) => {
      unlinkSync(join(directory, 'README.md'));

      return Promise.resolve();
    },
  });

  const box: ExecutionProvider = {
    kind: host.kind,
    remote: host.remote,
    capabilities: host.capabilities,
    prepareHost: host.prepareHost,
    spawnHarness: host.spawnHarness,
    transferArchive: host.transferArchive,
    runCommand: async (spec) => {
      if (spec.argv.at(-1)?.endsWith('\nx') === true) {
        removing.resolve();

        await released.promise;
      }

      return host.runCommand(spec);
    },
    suspendHost: host.suspendHost,
    destroyHost: host.destroyHost,
    dispose: host.dispose,
  };

  const daemon = await ctx.startDaemon({
    prefix: 'atc-workspace-daemon-',
    options: () => ({
      adapter: buildMockAgentAdapter(),
      gitTransports: ['https', 'ssh', 'http', 'file'],
      targets: [
        buildMockExecutionTarget({
          id: 'local',
          kind: 'local-pty',
          identity: 'test:local',
          provider: buildStubDirProvider({ kind: 'local-pty' }),
        }),
        buildMockExecutionTarget({
          id: 'box',
          kind: box.kind,
          identity: 'test:box',
          provider: box,
        }),
      ],
    }),
  });

  const releaseRemoval = registerTestCleanup(() => {
    released.resolve();
  });

  const spawn = daemon.client.sendRequest('session.spawn', {
    cwd: join(ctx.directory, 'box', 'ws'),
    target: 'box',
    workspace: { kind: 'path', path: ctx.work },
  });

  await removing.promise;

  mkdirSync(join(ctx.directory, 'elsewhere'));
  writeFileSync(join(ctx.directory, 'elsewhere', 'mine.txt'), 'kept\n');

  const local = await daemon.client.sendRequest('session.spawn', {
    cwd: join(ctx.directory, 'elsewhere'),
    target: 'local',
  });

  releaseRemoval();

  await spawn.catch(() => null);

  expect(getRecord(local, 'session')['alive']).toBe(true);

  await expect(spawn).rejects.toMatchObject({ code: 'workspace_mismatch' });

  expect(existsSync(join(ctx.directory, 'box', 'ws'))).toBeFalse();
  expect(readFileSync(join(ctx.directory, 'elsewhere', 'mine.txt'), 'utf8')).toBe('kept\n');
});

test('it keeps a checkout that a local spawn still starting runs inside when its spawn fails on a target without hosts', async () => {
  const ctx = await setupTest();

  const transferred = Promise.withResolvers<void>();
  const releasedTransfer = Promise.withResolvers<void>();
  const preparing = Promise.withResolvers<void>();
  const releasedPrepare = Promise.withResolvers<void>();

  const host = buildStubDirProvider({
    afterTransfer: async (directory) => {
      unlinkSync(join(directory, 'README.md'));

      transferred.resolve();

      await releasedTransfer.promise;
    },
  });

  const prepareHost = mock<ExecutionProvider['prepareHost']>(host.prepareHost)
    .mockImplementationOnce(host.prepareHost)
    .mockImplementationOnce(async () => {
      preparing.resolve();

      await releasedPrepare.promise;
    });

  const box: ExecutionProvider = {
    kind: host.kind,
    remote: host.remote,
    capabilities: host.capabilities,
    prepareHost,
    spawnHarness: host.spawnHarness,
    transferArchive: host.transferArchive,
    runCommand: host.runCommand,
    suspendHost: host.suspendHost,
    destroyHost: host.destroyHost,
    dispose: host.dispose,
  };

  const daemon = await ctx.startDaemon({
    prefix: 'atc-workspace-daemon-',
    options: () => ({
      adapter: buildMockAgentAdapter(),
      gitTransports: ['https', 'ssh', 'http', 'file'],
      targets: [
        buildMockExecutionTarget({
          id: 'local',
          kind: 'local-pty',
          identity: 'test:local',
          provider: buildStubDirProvider({ kind: 'local-pty' }),
        }),
        buildMockExecutionTarget({
          id: 'box',
          kind: box.kind,
          identity: 'test:box',
          provider: box,
        }),
      ],
    }),
  });

  // Released before the daemon stops and its directories go, so the held requests do not outlive them.
  const releaseTransfer = registerTestCleanup(() => {
    releasedTransfer.resolve();
  });

  const releasePrepare = registerTestCleanup(() => {
    releasedPrepare.resolve();
  });

  const destination = join(ctx.directory, 'box', 'ws');

  const spawn = daemon.client.sendRequest('session.spawn', {
    cwd: destination,
    target: 'box',
    workspace: { kind: 'path', path: ctx.work },
  });

  await transferred.promise;

  mkdirSync(join(destination, 'inner'));
  writeFileSync(join(destination, 'inner', 'mine.txt'), 'kept\n');

  const inside = daemon.client.sendRequest('session.spawn', {
    cwd: join(destination, 'inner'),
    target: 'box',
  });

  await preparing.promise;

  releaseTransfer();

  await spawn.catch(() => null);

  const kept = readdirSync(join(destination, 'inner'));

  releasePrepare();

  const started = await inside;

  await expect(spawn).rejects.toMatchObject({
    code: 'workspace_mismatch',
    data: { leftDir: destination },
  });

  expect(kept).toStrictEqual(['mine.txt']);
  expect(getRecord(started, 'session')['alive']).toBe(true);
});

test('it keeps a checkout that a local spawn starts inside while its failed workspace spawn resolves the sessions on a target without hosts', async () => {
  const ctx = await setupTest();

  const resolving = Promise.withResolvers<void>();
  const releasedResolve = Promise.withResolvers<void>();
  const preparing = Promise.withResolvers<void>();
  const releasedPrepare = Promise.withResolvers<void>();

  const host = buildStubDirProvider({
    afterTransfer: (directory) => {
      unlinkSync(join(directory, 'README.md'));

      return Promise.resolve();
    },
  });

  const prepareHost = mock<ExecutionProvider['prepareHost']>(host.prepareHost)
    .mockImplementationOnce(host.prepareHost)
    .mockImplementationOnce(async () => {
      preparing.resolve();

      await releasedPrepare.promise;
    });

  const box: ExecutionProvider = {
    kind: host.kind,
    remote: host.remote,
    capabilities: host.capabilities,
    prepareHost,
    spawnHarness: host.spawnHarness,
    transferArchive: host.transferArchive,
    runCommand: async (spec) => {
      if (spec.argv.length === 5 && spec.argv[4] === join(ctx.directory, 'elsewhere')) {
        resolving.resolve();

        await releasedResolve.promise;
      }

      return host.runCommand(spec);
    },
    suspendHost: host.suspendHost,
    destroyHost: host.destroyHost,
    dispose: host.dispose,
  };

  const daemon = await ctx.startDaemon({
    prefix: 'atc-workspace-daemon-',
    options: () => ({
      adapter: buildMockAgentAdapter(),
      gitTransports: ['https', 'ssh', 'http', 'file'],
      targets: [
        buildMockExecutionTarget({
          id: 'local',
          kind: 'local-pty',
          identity: 'test:local',
          provider: buildStubDirProvider({ kind: 'local-pty' }),
        }),
        buildMockExecutionTarget({
          id: 'box',
          kind: box.kind,
          identity: 'test:box',
          provider: box,
        }),
      ],
    }),
  });

  const releaseResolve = registerTestCleanup(() => {
    releasedResolve.resolve();
  });

  const releasePrepare = registerTestCleanup(() => {
    releasedPrepare.resolve();
  });

  mkdirSync(join(ctx.directory, 'elsewhere'));

  await daemon.client.sendRequest('session.spawn', {
    cwd: join(ctx.directory, 'elsewhere'),
    target: 'local',
  });

  const destination = join(ctx.directory, 'box', 'ws');

  const spawn = daemon.client.sendRequest('session.spawn', {
    cwd: destination,
    target: 'box',
    workspace: { kind: 'path', path: ctx.work },
  });

  await resolving.promise;

  mkdirSync(join(destination, 'inner'));
  writeFileSync(join(destination, 'inner', 'mine.txt'), 'kept\n');

  const inside = daemon.client.sendRequest('session.spawn', {
    cwd: join(destination, 'inner'),
    target: 'box',
  });

  await preparing.promise;

  releaseResolve();

  await spawn.catch(() => null);

  const kept = readdirSync(join(destination, 'inner'));

  releasePrepare();

  const started = await inside;

  await expect(spawn).rejects.toMatchObject({
    code: 'workspace_mismatch',
    data: { leftDir: destination },
  });

  expect(kept).toStrictEqual(['mine.txt']);
  expect(getRecord(started, 'session')['alive']).toBe(true);
});

test('it refuses a local spawn in a relative directory while a failed workspace spawn removes its checkout on a target without hosts', async () => {
  const ctx = await setupTest();

  const removing = Promise.withResolvers<void>();
  const released = Promise.withResolvers<void>();

  const host = buildStubDirProvider({
    afterTransfer: (directory) => {
      unlinkSync(join(directory, 'README.md'));

      return Promise.resolve();
    },
  });

  const box: ExecutionProvider = {
    kind: host.kind,
    remote: host.remote,
    capabilities: host.capabilities,
    prepareHost: host.prepareHost,
    spawnHarness: host.spawnHarness,
    transferArchive: host.transferArchive,
    runCommand: async (spec) => {
      if (spec.argv.at(-1)?.endsWith('\nx') === true) {
        removing.resolve();

        await released.promise;
      }

      return host.runCommand(spec);
    },
    suspendHost: host.suspendHost,
    destroyHost: host.destroyHost,
    dispose: host.dispose,
  };

  const daemon = await ctx.startDaemon({
    prefix: 'atc-workspace-daemon-',
    options: () => ({
      adapter: buildMockAgentAdapter(),
      gitTransports: ['https', 'ssh', 'http', 'file'],
      targets: [
        buildMockExecutionTarget({
          id: 'local',
          kind: 'local-pty',
          identity: 'test:local',
          provider: buildStubDirProvider({ kind: 'local-pty' }),
        }),
        buildMockExecutionTarget({
          id: 'box',
          kind: box.kind,
          identity: 'test:box',
          provider: box,
        }),
      ],
    }),
  });

  // The held removal must be released before the daemon stops, or teardown blocks on it.
  const releaseRemoval = registerTestCleanup(() => {
    released.resolve();
  });

  const spawn = daemon.client.sendRequest('session.spawn', {
    cwd: join(ctx.directory, 'box', 'ws'),
    target: 'box',
    workspace: { kind: 'path', path: ctx.work },
  });

  await removing.promise;

  const local = daemon.client.sendRequest('session.spawn', { cwd: 'relative', target: 'local' });

  await local.catch(() => null);

  releaseRemoval();

  await spawn.catch(() => null);

  await expect(local).rejects.toMatchObject({
    code: 'workspace_overlap',
    data: { directory: 'relative' },
  });

  await expect(spawn).rejects.toMatchObject({ code: 'workspace_mismatch' });
});

test('it refuses a workspace spawn whose cwd is relative before anything runs', async () => {
  const ctx = await setupTest();

  const box = buildStubDirProvider();

  const daemon = await ctx.startDaemon({
    prefix: 'atc-workspace-daemon-',
    options: () => ({
      adapter: buildMockAgentAdapter(),
      gitTransports: ['https', 'ssh', 'http', 'file'],
      targets: [
        buildMockExecutionTarget({
          id: 'local',
          kind: 'local-pty',
          identity: 'test:local',
          provider: buildStubDirProvider({ kind: 'local-pty' }),
        }),
        buildMockExecutionTarget({
          id: 'box',
          kind: box.kind,
          identity: 'test:box',
          provider: box,
        }),
      ],
    }),
  });

  const spawn = daemon.client.sendRequest('session.spawn', {
    cwd: 'ws',
    target: 'box',
    workspace: { kind: 'path', path: ctx.work },
  });

  await spawn.catch(() => null);

  await expect(spawn).rejects.toMatchObject({ code: 'bad_args' });

  expect(box.calls).toStrictEqual([]);
});

test('it refuses a directory outside git as the workspace of a target off the daemon host', async () => {
  const ctx = await setupTest();

  const box = buildStubDirProvider();

  const daemon = await ctx.startDaemon({
    prefix: 'atc-workspace-daemon-',
    options: () => ({
      adapter: buildMockAgentAdapter(),
      gitTransports: ['https', 'ssh', 'http', 'file'],
      targets: [
        buildMockExecutionTarget({
          id: 'local',
          kind: 'local-pty',
          identity: 'test:local',
          provider: buildStubDirProvider({ kind: 'local-pty' }),
        }),
        buildMockExecutionTarget({
          id: 'box',
          kind: box.kind,
          identity: 'test:box',
          provider: box,
        }),
      ],
    }),
  });

  const plain = join(daemon.directory, 'plain');

  mkdirSync(plain);

  const spawn = daemon.client.sendRequest('session.spawn', {
    cwd: join(daemon.directory, 'box', 'ws'),
    target: 'box',
    workspace: { kind: 'path', path: plain },
  });

  await spawn.catch(() => null);

  await expect(spawn).rejects.toMatchObject({ code: 'not_a_git_repo' });

  expect(box.calls).toStrictEqual([]);
});

test('it runs a local session in a directory outside git as it stands', async () => {
  const ctx = await setupTest();

  const daemon = await ctx.startDaemon({
    prefix: 'atc-workspace-daemon-',
    options: () => ({
      adapter: buildMockAgentAdapter(),
      gitTransports: ['https', 'ssh', 'http', 'file'],
      targets: [
        buildMockExecutionTarget({
          id: 'local',
          kind: 'local-pty',
          identity: 'test:local',
          provider: buildStubDirProvider({ kind: 'local-pty' }),
        }),
        buildMockExecutionTarget({
          id: 'box',
          kind: 'fixture-dir',
          identity: 'test:box',
          provider: buildStubDirProvider(),
        }),
      ],
    }),
  });

  const plain = join(daemon.directory, 'plain');

  mkdirSync(plain);

  const spawned = await daemon.client.sendRequest('session.spawn', {
    cwd: plain,
    target: 'local',
    workspace: { kind: 'path', path: plain },
  });

  const store = await openTestStateStore(daemon.dbPath);

  registerTestCleanup(() => store.stop());

  const rows = await store.readMaterializations();

  expect(getRecord(spawned, 'session')).not.toContainKey('workspace');
  expect(getRecord(spawned, 'session')['cwd']).toBe(plain);
  expect(rows).toStrictEqual([]);
});

test('it refuses to run a local repository in place when git cannot read its config', async () => {
  const ctx = await setupTest();

  const daemon = await ctx.startDaemon({
    prefix: 'atc-workspace-daemon-',
    options: () => ({
      adapter: buildMockAgentAdapter(),
      gitTransports: ['https', 'ssh', 'http', 'file'],
      targets: [
        buildMockExecutionTarget({
          id: 'local',
          kind: 'local-pty',
          identity: 'test:local',
          provider: buildStubDirProvider({ kind: 'local-pty' }),
        }),
        buildMockExecutionTarget({
          id: 'box',
          kind: 'fixture-dir',
          identity: 'test:box',
          provider: buildStubDirProvider(),
        }),
      ],
    }),
  });

  writeFileSync(join(ctx.work, '.git', 'config'), '[[[\n');

  const spawn = daemon.client.sendRequest('session.spawn', {
    cwd: ctx.work,
    target: 'local',
    workspace: { kind: 'path', path: ctx.work },
  });

  await spawn.catch(() => null);

  await expect(spawn).rejects.toMatchObject({
    code: 'unreadable_tree',
    data: { phase: 'resolving' },
  });
});

test('it refuses to run a local repository in place when git does not trust its owner', async () => {
  const ctx = await setupTest();

  const daemon = await ctx.startDaemon({
    prefix: 'atc-workspace-daemon-',
    options: () => ({
      adapter: buildMockAgentAdapter(),
      gitTransports: ['https', 'ssh', 'http', 'file'],
      targets: [
        buildMockExecutionTarget({
          id: 'local',
          kind: 'local-pty',
          identity: 'test:local',
          provider: buildStubDirProvider({ kind: 'local-pty' }),
        }),
        buildMockExecutionTarget({
          id: 'box',
          kind: 'fixture-dir',
          identity: 'test:box',
          provider: buildStubDirProvider(),
        }),
      ],
    }),
  });

  // host system and global config are kept out, since a host that lists the repository under safe.directory trusts it whatever its owner.
  updateEnv('GIT_TEST_ASSUME_DIFFERENT_OWNER', '1');
  updateEnv('GIT_CONFIG_NOSYSTEM', '1');
  updateEnv('GIT_CONFIG_GLOBAL', '/dev/null');

  const spawn = daemon.client.sendRequest('session.spawn', {
    cwd: ctx.work,
    target: 'local',
    workspace: { kind: 'path', path: ctx.work },
  });

  await spawn.catch(() => null);

  await expect(spawn).rejects.toMatchObject({
    code: 'unreadable_tree',
    data: { phase: 'resolving' },
  });
});

test('it runs a local spawn without a workspace in a repository git cannot read', async () => {
  const ctx = await setupTest();

  const daemon = await ctx.startDaemon({
    prefix: 'atc-workspace-daemon-',
    options: () => ({
      adapter: buildMockAgentAdapter(),
      gitTransports: ['https', 'ssh', 'http', 'file'],
      targets: [
        buildMockExecutionTarget({
          id: 'local',
          kind: 'local-pty',
          identity: 'test:local',
          provider: buildStubDirProvider({ kind: 'local-pty' }),
        }),
        buildMockExecutionTarget({
          id: 'box',
          kind: 'fixture-dir',
          identity: 'test:box',
          provider: buildStubDirProvider(),
        }),
      ],
    }),
  });

  writeFileSync(join(ctx.work, '.git', 'config'), '[[[\n');

  const spawned = await daemon.client.sendRequest('session.spawn', { cwd: ctx.work });

  expect(getRecord(spawned, 'session')).toMatchObject({
    cwd: ctx.work,
    locator: { targetID: 'local' },
  });
});

test('it refuses a local directory outside git as the workspace of a spawn elsewhere', async () => {
  const ctx = await setupTest();

  const daemon = await ctx.startDaemon({
    prefix: 'atc-workspace-daemon-',
    options: () => ({
      adapter: buildMockAgentAdapter(),
      gitTransports: ['https', 'ssh', 'http', 'file'],
      targets: [
        buildMockExecutionTarget({
          id: 'local',
          kind: 'local-pty',
          identity: 'test:local',
          provider: buildStubDirProvider({ kind: 'local-pty' }),
        }),
        buildMockExecutionTarget({
          id: 'box',
          kind: 'fixture-dir',
          identity: 'test:box',
          provider: buildStubDirProvider(),
        }),
      ],
    }),
  });

  const plain = join(daemon.directory, 'plain');

  mkdirSync(plain);

  const spawn = daemon.client.sendRequest('session.spawn', {
    cwd: join(daemon.directory, 'elsewhere'),
    target: 'local',
    workspace: { kind: 'path', path: plain },
  });

  await spawn.catch(() => null);

  await expect(spawn).rejects.toMatchObject({ code: 'bad_args', data: { phase: 'resolving' } });

  expect(existsSync(join(daemon.directory, 'elsewhere'))).toBeFalse();
});

test('it materializes a git source on the local target like on any other', async () => {
  const ctx = await setupTest();

  const daemon = await ctx.startDaemon({
    prefix: 'atc-workspace-daemon-',
    options: () => ({
      adapter: buildMockAgentAdapter(),
      gitTransports: ['https', 'ssh', 'http', 'file'],
      targets: [
        buildMockExecutionTarget({
          id: 'local',
          kind: 'local-pty',
          identity: 'test:local',
          provider: buildStubDirProvider({ kind: 'local-pty' }),
        }),
        buildMockExecutionTarget({
          id: 'box',
          kind: 'fixture-dir',
          identity: 'test:box',
          provider: buildStubDirProvider(),
        }),
      ],
    }),
  });

  const destination = join(ctx.directory, 'local', 'ws');

  const spawned = await daemon.client.sendRequest('session.spawn', {
    cwd: destination,
    target: 'local',
    workspace: { kind: 'git', url: ctx.upstream, ref: 'main' },
  });

  const head = await $`git rev-parse HEAD`.env(ctx.env).cwd(destination).text();

  expect(spawned).toMatchObject({
    session: { cwd: destination, workspace: { repoURL: ctx.upstream, sha: ctx.sha, ref: 'main' } },
  });

  expect(head.trim()).toBe(ctx.sha);
});

test('it materializes a git source without a cwd under the home on the local target and answers with its directory', async () => {
  const ctx = await setupTest();
  const committed = await $`git show ${ctx.sha}:README.md`.env(ctx.env).cwd(ctx.work).text();

  const home = join(ctx.directory, 'home');

  const daemon = await ctx.startDaemon({
    prefix: 'atc-workspace-daemon-',
    options: () => ({
      adapter: buildMockAgentAdapter(),
      gitTransports: ['https', 'ssh', 'http', 'file'],
      homeDir: home,
      targets: [
        buildMockExecutionTarget({
          id: 'local',
          kind: 'local-pty',
          identity: 'test:local',
          provider: buildStubDirProvider({ kind: 'local-pty' }),
        }),
        buildMockExecutionTarget({
          id: 'box',
          kind: 'fixture-dir',
          identity: 'test:box',
          provider: buildStubDirProvider(),
        }),
      ],
    }),
  });

  const head = await $`git rev-parse HEAD`.env(ctx.env).cwd(ctx.work).text();

  const sha = head.trim();
  const destination = join(home, '.local/share/atc/workspaces', `upstream-main-${sha.slice(0, 7)}`);

  const spawned = await daemon.client.sendRequest('session.spawn', {
    target: 'local',
    workspace: { kind: 'git', url: ctx.upstream, ref: 'main', sha },
  });

  expect(spawned).toMatchObject({
    session: {
      cwd: destination,
      repoRoot: destination,
      name: `upstream-main-${sha.slice(0, 7)}`,
      workspace: { repoURL: ctx.upstream, sha, ref: 'main' },
    },
  });

  expect(readFileSync(join(destination, 'README.md'), 'utf8')).toBe(committed);
});

test('it groups a git source without a cwd that lands at the base of a root inside another work tree under its own clone', async () => {
  const ctx = await setupTest();

  const enclosing = join(ctx.directory, 'enclosing');
  const root = join(enclosing, 'checkouts');
  const base = join(root, 'upstream-main');

  mkdirSync(enclosing);

  await $`git init -q`.env(ctx.env).cwd(enclosing).quiet();

  const daemon = await ctx.startDaemon({
    prefix: 'atc-workspace-daemon-',
    options: () => ({
      adapter: buildMockAgentAdapter(),
      gitTransports: ['https', 'ssh', 'http', 'file'],
      workspaceRoots: { root, targetRoots: new Map() },
      targets: [
        buildMockExecutionTarget({
          id: 'local',
          kind: 'local-pty',
          identity: 'test:local',
          provider: buildStubDirProvider({ kind: 'local-pty' }),
        }),
      ],
    }),
  });

  const spawned = await daemon.client.sendRequest('session.spawn', {
    target: 'local',
    workspace: { kind: 'git', url: ctx.upstream, ref: 'main' },
  });

  expect(spawned).toMatchObject({ session: { cwd: base, repoRoot: base } });
});

test('it lands concurrent spawns of one repository without a cwd beside a directory that exists and leaves that directory as it was', async () => {
  const ctx = await setupTest();
  const committed = await $`git show ${ctx.sha}:README.md`.env(ctx.env).cwd(ctx.work).text();

  const home = join(ctx.directory, 'home');
  const base = join(home, '.local/share/atc/workspaces', 'upstream-main');

  mkdirSync(base, { recursive: true });
  writeFileSync(join(base, 'mine.txt'), 'keep\n');

  const daemon = await ctx.startDaemon({
    prefix: 'atc-workspace-daemon-',
    options: () => ({
      adapter: buildMockAgentAdapter(),
      gitTransports: ['https', 'ssh', 'http', 'file'],
      homeDir: home,
      targets: [
        buildMockExecutionTarget({
          id: 'local',
          kind: 'local-pty',
          identity: 'test:local',
          provider: buildStubDirProvider({ kind: 'local-pty' }),
        }),
        buildMockExecutionTarget({
          id: 'box',
          kind: 'fixture-dir',
          identity: 'test:box',
          provider: buildStubDirProvider(),
        }),
      ],
    }),
  });

  const workspace = { kind: 'git', url: ctx.upstream, ref: 'main' };

  const spawned = await Promise.all([
    daemon.client.sendRequest('session.spawn', { target: 'local', workspace }),
    daemon.client.sendRequest('session.spawn', { target: 'local', workspace }),
  ]);

  const sessions = spawned.map((answer) => getRecord(answer, 'session'));

  expect({
    distinctIDs: new Set(sessions.map((session) => session['id'])).size,
    landed: sessions
      .map((session) => [String(session['cwd']), String(session['name'])])
      .toSorted((left, right) => left.join('\0').localeCompare(right.join('\0'))),
    listed: await daemon.client.sendRequest('session.list'),
    workspaces: readdirSync(join(home, '.local/share/atc/workspaces')).toSorted(),
    logs: daemon.logs,
  }).toStrictEqual({
    distinctIDs: 2,
    landed: [
      [`${base}-2`, 'upstream-main-2'],
      [`${base}-3`, 'upstream-main-3'],
    ],
    listed: expect.anything(),
    workspaces: ['upstream-main', 'upstream-main-2', 'upstream-main-3'],
    logs: expect.any(Array),
  });

  expect(readdirSync(base)).toStrictEqual(['mine.txt']);
  expect(readFileSync(join(base, 'mine.txt'), 'utf8')).toBe('keep\n');
  expect(readFileSync(join(`${base}-2`, 'README.md'), 'utf8')).toBe(committed);
  expect(readFileSync(join(`${base}-3`, 'README.md'), 'utf8')).toBe(committed);
});

test('it lands a git source without a cwd under the root the config sets for its target', async () => {
  const ctx = await setupTest();
  const committed = await $`git show ${ctx.sha}:README.md`.env(ctx.env).cwd(ctx.work).text();

  const root = join(ctx.directory, 'roots', 'box');

  const daemon = await ctx.startDaemon({
    prefix: 'atc-workspace-daemon-',
    options: () => ({
      adapter: buildMockAgentAdapter(),
      gitTransports: ['https', 'ssh', 'http', 'file'],
      workspaceRoots: {
        root: join(ctx.directory, 'roots', 'all'),
        targetRoots: new Map([['box', root]]),
      },
      targets: [
        buildMockExecutionTarget({
          id: 'local',
          kind: 'local-pty',
          identity: 'test:local',
          provider: buildStubDirProvider({ kind: 'local-pty' }),
        }),
        buildMockExecutionTarget({
          id: 'box',
          kind: 'fixture-dir',
          identity: 'test:box',
          provider: buildStubDirProvider(),
        }),
      ],
    }),
  });

  const spawned = await daemon.client.sendRequest('session.spawn', {
    target: 'box',
    workspace: { kind: 'git', url: ctx.upstream, ref: 'main' },
  });

  expect(spawned).toMatchObject({ session: { cwd: join(root, 'upstream-main') } });
  expect(readFileSync(join(root, 'upstream-main', 'README.md'), 'utf8')).toBe(committed);
});

test('it refuses a git source without a cwd whose root it cannot write after one attempt, with the cause', async () => {
  const ctx = await setupTest();

  const root = join(ctx.directory, 'read-only');
  const user = resolveUnprivilegedUser();

  mkdirSync(root, { mode: 0o555 });
  registerTestCleanup(grantTraversal(root, user, ctx.directory));

  const box = buildStubMemoryProvider({
    kind: 'fixture-dir',

    // The workspace is made by the user the host runs its commands as, which cannot write the root.
    runCommand: (spec) =>
      spec.argv[2]?.startsWith('mkdir -p') === true
        ? runLocalCommand(spec, user)
        : runLocalCommand(spec),
  });

  const daemon = await ctx.startDaemon({
    prefix: 'atc-workspace-daemon-',
    options: () => ({
      adapter: buildMockAgentAdapter(),
      gitTransports: ['https', 'ssh', 'http', 'file'],
      workspaceRoots: { root, targetRoots: new Map() },
      targets: [
        buildMockExecutionTarget({
          id: 'local',
          kind: 'local-pty',
          identity: 'test:local',
          provider: buildStubDirProvider({ kind: 'local-pty' }),
        }),
        buildMockExecutionTarget({
          id: 'box',
          kind: box.kind,
          identity: 'test:box',
          provider: box,
        }),
      ],
    }),
  });

  const spawn = daemon.client.sendRequest('session.spawn', {
    target: 'box',
    workspace: { kind: 'git', url: ctx.upstream, ref: 'main' },
  });

  await spawn.catch(() => null);

  await expect(spawn).rejects.toBeInstanceOf(AtcError);

  await expect(spawn).rejects.toMatchObject({
    code: 'transfer_failed',
    message: expect.toInclude('Permission denied'),
  });

  expect(
    box.commands.filter((command) => command.argv[0] === 'sh' && command.argv[4] === root),
  ).toStrictEqual([
    {
      argv: ['sh', '-c', expect.toStartWith('mkdir -p'), 'sh', root, join(root, 'upstream-main')],
      cwd: '/',
      host: expect.any(String),
    },
  ]);
});

test('it refuses a spawn without a cwd or a workspace as bad_args', async () => {
  const ctx = await setupTest();

  const daemon = await ctx.startDaemon({
    prefix: 'atc-workspace-daemon-',
    options: () => ({
      adapter: buildMockAgentAdapter(),
      gitTransports: ['https', 'ssh', 'http', 'file'],
      targets: [
        buildMockExecutionTarget({
          id: 'local',
          kind: 'local-pty',
          identity: 'test:local',
          provider: buildStubDirProvider({ kind: 'local-pty' }),
        }),
        buildMockExecutionTarget({
          id: 'box',
          kind: 'fixture-dir',
          identity: 'test:box',
          provider: buildStubDirProvider(),
        }),
      ],
    }),
  });

  const spawn = daemon.client.sendRequest('session.spawn', { target: 'local' });

  await spawn.catch(() => null);

  await expect(spawn).rejects.toMatchObject({
    code: 'bad_args',
    message: 'session.spawn requires a cwd',
  });
});

test('it refuses a spawn without a cwd whose workspace is not a git source before anything runs', async () => {
  const ctx = await setupTest();

  const box = buildStubDirProvider();

  const daemon = await ctx.startDaemon({
    prefix: 'atc-workspace-daemon-',
    options: () => ({
      adapter: buildMockAgentAdapter(),
      gitTransports: ['https', 'ssh', 'http', 'file'],
      targets: [
        buildMockExecutionTarget({
          id: 'local',
          kind: 'local-pty',
          identity: 'test:local',
          provider: buildStubDirProvider({ kind: 'local-pty' }),
        }),
        buildMockExecutionTarget({
          id: 'box',
          kind: box.kind,
          identity: 'test:box',
          provider: box,
        }),
      ],
    }),
  });

  const spawn = daemon.client.sendRequest('session.spawn', {
    target: 'box',
    workspace: { kind: 'path', path: ctx.work },
  });

  await spawn.catch(() => null);

  await expect(spawn).rejects.toMatchObject({
    code: 'bad_args',
    message: 'session.spawn requires a cwd',
  });

  expect(box.calls).toStrictEqual([]);
});

test('it runs a local spawn without a workspace in its directory as it stands', async () => {
  const ctx = await setupTest();

  const daemon = await ctx.startDaemon({
    prefix: 'atc-workspace-daemon-',
    options: () => ({
      adapter: buildMockAgentAdapter(),
      gitTransports: ['https', 'ssh', 'http', 'file'],
      targets: [
        buildMockExecutionTarget({
          id: 'local',
          kind: 'local-pty',
          identity: 'test:local',
          provider: buildStubDirProvider({ kind: 'local-pty' }),
        }),
        buildMockExecutionTarget({
          id: 'box',
          kind: 'fixture-dir',
          identity: 'test:box',
          provider: buildStubDirProvider(),
        }),
      ],
    }),
  });

  const spawned = await daemon.client.sendRequest('session.spawn', { cwd: ctx.work });
  const store = await openTestStateStore(daemon.dbPath);

  registerTestCleanup(() => store.stop());

  const rows = await store.readMaterializations();

  expect(getRecord(spawned, 'session')).not.toContainKey('workspace');

  expect(getRecord(spawned, 'session')).toMatchObject({
    cwd: ctx.work,
    locator: { targetID: 'local' },
  });

  expect(rows).toStrictEqual([]);
});

test('it checks out the sha of a git source that holds both on the branch its ref names', async () => {
  const ctx = await setupTest();

  const daemon = await ctx.startDaemon({
    prefix: 'atc-workspace-daemon-',
    options: () => ({
      adapter: buildMockAgentAdapter(),
      gitTransports: ['https', 'ssh', 'http', 'file'],
      targets: [
        buildMockExecutionTarget({
          id: 'local',
          kind: 'local-pty',
          identity: 'test:local',
          provider: buildStubDirProvider({ kind: 'local-pty' }),
        }),
        buildMockExecutionTarget({
          id: 'box',
          kind: 'fixture-dir',
          identity: 'test:box',
          provider: buildStubDirProvider(),
        }),
      ],
    }),
  });

  const pinned = await $`git rev-parse HEAD`
    .env(ctx.env)
    .cwd(ctx.work)
    .text()
    .then((text) => text.trim());

  writeFileSync(join(ctx.work, 'later.txt'), 'later\n');

  await $`git add later.txt`.env(ctx.env).cwd(ctx.work).quiet();
  await $`git commit --quiet -m later`.env(ctx.env).cwd(ctx.work).quiet();
  await $`git push --quiet origin main`.env(ctx.env).cwd(ctx.work).quiet();

  const destination = join(ctx.directory, 'box', 'ws');

  const spawned = await daemon.client.sendRequest('session.spawn', {
    cwd: destination,
    target: 'box',
    workspace: { kind: 'git', url: ctx.upstream, ref: 'main', sha: pinned },
  });

  const head = await $`git rev-parse HEAD`.env(ctx.env).cwd(destination).text();
  const branch = await $`git symbolic-ref HEAD`.env(ctx.env).cwd(destination).nothrow().text();

  expect(getRecord(spawned, 'session')['workspace']).toStrictEqual({
    repoURL: ctx.upstream,
    sha: pinned,
    ref: 'main',
    materializedAt: expect.toBeNumber(),
  });

  expect(head.trim()).toBe(pinned);
  expect(branch.trim()).toBe('refs/heads/main');
  expect(existsSync(join(destination, 'later.txt'))).toBeFalse();
});

test("it runs git from the daemon's PATH for a git spawn on an allowed transport", async () => {
  const ctx = await setupTest();

  const box = buildStubDirProvider();

  const daemon = await ctx.startDaemon({
    prefix: 'atc-workspace-daemon-',
    options: () => ({
      adapter: buildMockAgentAdapter(),
      targets: [
        buildMockExecutionTarget({
          id: 'local',
          kind: 'local-pty',
          identity: 'test:local',
          provider: buildStubDirProvider({ kind: 'local-pty' }),
        }),
        buildMockExecutionTarget({
          id: 'box',
          kind: box.kind,
          identity: 'test:box',
          provider: box,
        }),
      ],
    }),
  });

  createStubBin(daemon.directory, 'git', {
    script: `#!/bin/sh\necho ran >> '${join(daemon.directory, 'git-ran')}'\nexit 1\n`,
  });

  updateEnv('PATH', `${daemon.directory}:${process.env['PATH'] ?? ''}`);

  await daemon.client
    .sendRequest('session.spawn', {
      cwd: join(daemon.directory, 'box', 'ws'),
      target: 'box',
      workspace: { kind: 'git', url: 'https://example.com/app.git', ref: 'main' },
    })
    .catch(() => null);

  expect(existsSync(join(daemon.directory, 'git-ran'))).toBeTrue();
});

test('it refuses a git source on a local transport before it runs git, transferring nothing', async () => {
  const ctx = await setupTest();

  const box = buildStubDirProvider();

  const daemon = await ctx.startDaemon({
    prefix: 'atc-workspace-daemon-',
    options: () => ({
      adapter: buildMockAgentAdapter(),
      targets: [
        buildMockExecutionTarget({
          id: 'local',
          kind: 'local-pty',
          identity: 'test:local',
          provider: buildStubDirProvider({ kind: 'local-pty' }),
        }),
        buildMockExecutionTarget({
          id: 'box',
          kind: box.kind,
          identity: 'test:box',
          provider: box,
        }),
      ],
    }),
  });

  createStubBin(ctx.directory, 'git', {
    script: `#!/bin/sh\necho ran >> '${join(ctx.directory, 'git-ran')}'\nexit 1\n`,
  });

  updateEnv('PATH', `${ctx.directory}:${process.env['PATH'] ?? ''}`);

  const spawn = daemon.client.sendRequest('session.spawn', {
    cwd: join(ctx.directory, 'box', 'ws'),
    target: 'box',
    workspace: { kind: 'git', url: `file://${ctx.upstream}`, ref: 'main' },
  });

  await spawn.catch(() => null);

  await expect(spawn).rejects.toStrictEqual(
    new AtcError(
      'invalid_git_url',
      "git transport 'file' is not allowed; the daemon fetches over https and ssh",
      { phase: 'resolving' },
    ),
  );

  expect(box.calls).toStrictEqual([]);
  expect(existsSync(join(ctx.directory, 'git-ran'))).toBeFalse();
});

test('it refuses a path source whose origin is a local repository, in git, transferring nothing', async () => {
  const ctx = await setupTest();

  const box = buildStubDirProvider();

  const daemon = await ctx.startDaemon({
    prefix: 'atc-workspace-daemon-',
    options: () => ({
      adapter: buildMockAgentAdapter(),
      targets: [
        buildMockExecutionTarget({
          id: 'local',
          kind: 'local-pty',
          identity: 'test:local',
          provider: buildStubDirProvider({ kind: 'local-pty' }),
        }),
        buildMockExecutionTarget({
          id: 'box',
          kind: box.kind,
          identity: 'test:box',
          provider: box,
        }),
      ],
    }),
  });

  const spawn = daemon.client.sendRequest('session.spawn', {
    cwd: join(ctx.directory, 'box', 'ws'),
    target: 'box',
    workspace: { kind: 'path', path: ctx.work },
  });

  await spawn.catch(() => null);

  await expect(spawn).rejects.toStrictEqual(
    new AtcError('clone_failed', "fatal: transport 'file' not allowed", { phase: 'cloning' }),
  );

  expect(box.calls).not.toPartiallyContain({ op: 'transfer' });
});

test('it holds a probe to the configured transports whatever transports it carries', async () => {
  const ctx = await setupTest();

  const box = buildStubDirProvider();

  const daemon = await ctx.startDaemon({
    prefix: 'atc-workspace-daemon-',
    options: () => ({
      adapter: buildMockAgentAdapter(),
      targets: [
        buildMockExecutionTarget({
          id: 'local',
          kind: 'local-pty',
          identity: 'test:local',
          provider: buildStubDirProvider({ kind: 'local-pty' }),
        }),
        buildMockExecutionTarget({
          id: 'box',
          kind: box.kind,
          identity: 'test:box',
          provider: box,
        }),
      ],
    }),
  });

  const probe = daemon.client.sendRequest('git.probe', {
    url: `file://${ctx.upstream}`,
    target: 'box',
    transports: ['file'],
    gitTransports: ['file'],
  });

  await probe.catch(() => null);

  await expect(probe).rejects.toMatchObject({ code: 'invalid_git_url' });

  expect(box.calls).toStrictEqual([]);
});

test('it holds a spawn to the configured transports whatever transports it carries', async () => {
  const ctx = await setupTest();

  const box = buildStubDirProvider();

  const daemon = await ctx.startDaemon({
    prefix: 'atc-workspace-daemon-',
    options: () => ({
      adapter: buildMockAgentAdapter(),
      targets: [
        buildMockExecutionTarget({
          id: 'local',
          kind: 'local-pty',
          identity: 'test:local',
          provider: buildStubDirProvider({ kind: 'local-pty' }),
        }),
        buildMockExecutionTarget({
          id: 'box',
          kind: box.kind,
          identity: 'test:box',
          provider: box,
        }),
      ],
    }),
  });

  const spawn = daemon.client.sendRequest('session.spawn', {
    cwd: join(ctx.directory, 'box', 'ws'),
    target: 'box',
    gitTransports: ['file'],
    workspace: { kind: 'git', url: `file://${ctx.upstream}`, ref: 'main' },
  });

  await spawn.catch(() => null);

  await expect(spawn).rejects.toMatchObject({ code: 'invalid_git_url' });

  expect(box.calls).toStrictEqual([]);
});

test('it refuses a git source that carries transports of its own as bad_args', async () => {
  const ctx = await setupTest();

  const box = buildStubDirProvider();

  const daemon = await ctx.startDaemon({
    prefix: 'atc-workspace-daemon-',
    options: () => ({
      adapter: buildMockAgentAdapter(),
      targets: [
        buildMockExecutionTarget({
          id: 'local',
          kind: 'local-pty',
          identity: 'test:local',
          provider: buildStubDirProvider({ kind: 'local-pty' }),
        }),
        buildMockExecutionTarget({
          id: 'box',
          kind: box.kind,
          identity: 'test:box',
          provider: box,
        }),
      ],
    }),
  });

  const spawn = daemon.client.sendRequest('session.spawn', {
    cwd: join(ctx.directory, 'box', 'ws'),
    target: 'box',
    workspace: {
      kind: 'git',
      url: `file://${ctx.upstream}`,
      ref: 'main',
      gitTransports: ['file'],
    },
  });

  await spawn.catch(() => null);

  await expect(spawn).rejects.toMatchObject({ code: 'bad_args' });

  expect(box.calls).toStrictEqual([]);
});

test('it holds git to the configured transports whatever the daemon environment allows', async () => {
  const ctx = await setupTest();

  updateEnv('GIT_ALLOW_PROTOCOL', 'https:ssh:file');
  updateEnv('ATC_GIT_ALLOW_PROTOCOL', 'https:ssh:file');

  const box = buildStubDirProvider();

  const daemon = await ctx.startDaemon({
    prefix: 'atc-workspace-daemon-',
    options: () => ({
      adapter: buildMockAgentAdapter(),
      targets: [
        buildMockExecutionTarget({
          id: 'local',
          kind: 'local-pty',
          identity: 'test:local',
          provider: buildStubDirProvider({ kind: 'local-pty' }),
        }),
        buildMockExecutionTarget({
          id: 'box',
          kind: box.kind,
          identity: 'test:box',
          provider: box,
        }),
      ],
    }),
  });

  const spawn = daemon.client.sendRequest('session.spawn', {
    cwd: join(ctx.directory, 'box', 'ws'),
    target: 'box',
    workspace: { kind: 'path', path: ctx.work },
  });

  await spawn.catch(() => null);

  await expect(spawn).rejects.toStrictEqual(
    new AtcError('clone_failed', "fatal: transport 'file' not allowed", { phase: 'cloning' }),
  );

  expect(box.calls).not.toPartiallyContain({ op: 'transfer' });
});

test('it materializes a spawn from the owner/repo shorthand at its GitHub https URL', async () => {
  const ctx = await setupTest();

  writeFileSync(
    join(ctx.directory, 'gitconfig'),
    `[url "file://${ctx.directory}/"]\n\tinsteadOf = https://github.com/acme/\n`,
  );

  updateEnv('GIT_CONFIG_GLOBAL', join(ctx.directory, 'gitconfig'));

  const daemon = await ctx.startDaemon({
    prefix: 'atc-workspace-daemon-',
    options: () => ({
      adapter: buildMockAgentAdapter(),
      gitTransports: ['https', 'ssh', 'http', 'file'],
      targets: [
        buildMockExecutionTarget({
          id: 'local',
          kind: 'local-pty',
          identity: 'test:local',
          provider: buildStubDirProvider({ kind: 'local-pty' }),
        }),
        buildMockExecutionTarget({
          id: 'box',
          kind: 'fixture-dir',
          identity: 'test:box',
          provider: buildStubDirProvider(),
        }),
      ],
    }),
  });

  const destination = join(ctx.directory, 'local', 'ws');

  const spawned = await daemon.client.sendRequest('session.spawn', {
    cwd: destination,
    target: 'local',
    workspace: { kind: 'git', url: 'acme/upstream', ref: 'main' },
  });

  expect(spawned).toMatchObject({
    session: { workspace: { repoURL: 'https://github.com/acme/upstream.git', ref: 'main' } },
  });
});

test("it runs git from the daemon's PATH for a probe under a valid transport list", async () => {
  const ctx = await setupTest();

  const box = buildStubDirProvider();

  const daemon = await ctx.startDaemon({
    prefix: 'atc-workspace-daemon-',
    options: () => ({
      adapter: buildMockAgentAdapter(),
      targets: [
        buildMockExecutionTarget({
          id: 'local',
          kind: 'local-pty',
          identity: 'test:local',
          provider: buildStubDirProvider({ kind: 'local-pty' }),
        }),
        buildMockExecutionTarget({
          id: 'box',
          kind: box.kind,
          identity: 'test:box',
          provider: box,
        }),
      ],
    }),
  });

  createStubBin(daemon.directory, 'git', {
    script: `#!/bin/sh\necho ran >> '${join(daemon.directory, 'git-ran')}'\nexit 1\n`,
  });

  updateEnv('PATH', `${daemon.directory}:${process.env['PATH'] ?? ''}`);

  await daemon.client
    .sendRequest('git.probe', { url: 'https://example.com/app.git', target: 'box' })
    .catch(() => null);

  expect(existsSync(join(daemon.directory, 'git-ran'))).toBeTrue();
});

test('it refuses a probe under an invalid transport list before any git runs', async () => {
  const ctx = await setupTest();

  const box = buildStubDirProvider();

  const daemon = await ctx.startDaemon({
    prefix: 'atc-workspace-daemon-',
    options: () => ({
      adapter: buildMockAgentAdapter(),
      gitTransports: {
        invalid:
          "workspaces.gitTransports holds 'ext', which atc never allows because it runs a command or reads a descriptor on the daemon host; the daemon runs no git until it is fixed",
      },
      targets: [
        buildMockExecutionTarget({
          id: 'local',
          kind: 'local-pty',
          identity: 'test:local',
          provider: buildStubDirProvider({ kind: 'local-pty' }),
        }),
        buildMockExecutionTarget({
          id: 'box',
          kind: box.kind,
          identity: 'test:box',
          provider: box,
        }),
      ],
    }),
  });

  createStubBin(daemon.directory, 'git', {
    script: `#!/bin/sh\necho ran >> '${join(daemon.directory, 'git-ran')}'\nexit 1\n`,
  });

  updateEnv('PATH', `${daemon.directory}:${process.env['PATH'] ?? ''}`);

  const refused = daemon.client.sendRequest('git.probe', {
    url: 'https://example.com/app.git',
    target: 'box',
  });

  await refused.catch(() => null);

  await expect(refused).rejects.toMatchObject({
    code: 'git_transports_invalid',
    message:
      "workspaces.gitTransports in config.json is invalid, so the daemon runs no git: workspaces.gitTransports holds 'ext', which atc never allows because it runs a command or reads a descriptor on the daemon host; the daemon runs no git until it is fixed",
  });

  expect(existsSync(join(daemon.directory, 'git-ran'))).toBeFalse();
  expect(box.calls).toStrictEqual([]);
});

test('it refuses a git spawn under an invalid transport list before any git runs', async () => {
  const ctx = await setupTest();

  const box = buildStubDirProvider();

  const daemon = await ctx.startDaemon({
    prefix: 'atc-workspace-daemon-',
    options: () => ({
      adapter: buildMockAgentAdapter(),
      gitTransports: {
        invalid:
          "workspaces.gitTransports holds 'ext', which atc never allows because it runs a command or reads a descriptor on the daemon host; the daemon runs no git until it is fixed",
      },
      targets: [
        buildMockExecutionTarget({
          id: 'local',
          kind: 'local-pty',
          identity: 'test:local',
          provider: buildStubDirProvider({ kind: 'local-pty' }),
        }),
        buildMockExecutionTarget({
          id: 'box',
          kind: box.kind,
          identity: 'test:box',
          provider: box,
        }),
      ],
    }),
  });

  createStubBin(daemon.directory, 'git', {
    script: `#!/bin/sh\necho ran >> '${join(daemon.directory, 'git-ran')}'\nexit 1\n`,
  });

  updateEnv('PATH', `${daemon.directory}:${process.env['PATH'] ?? ''}`);

  const refused = daemon.client.sendRequest('session.spawn', {
    cwd: join(daemon.directory, 'box', 'ws'),
    target: 'box',
    workspace: { kind: 'git', url: 'https://example.com/app.git', ref: 'main' },
  });

  await refused.catch(() => null);

  await expect(refused).rejects.toMatchObject({
    code: 'git_transports_invalid',
    message:
      "workspaces.gitTransports in config.json is invalid, so the daemon runs no git: workspaces.gitTransports holds 'ext', which atc never allows because it runs a command or reads a descriptor on the daemon host; the daemon runs no git until it is fixed",
  });

  expect(existsSync(join(daemon.directory, 'git-ran'))).toBeFalse();
  expect(box.calls).toStrictEqual([]);
});

test("it runs git from the daemon's PATH for a checkout spawn under a valid transport list", async () => {
  const ctx = await setupTest();

  const box = buildStubDirProvider();

  const daemon = await ctx.startDaemon({
    prefix: 'atc-workspace-daemon-',
    options: () => ({
      adapter: buildMockAgentAdapter(),
      targets: [
        buildMockExecutionTarget({
          id: 'local',
          kind: 'local-pty',
          identity: 'test:local',
          provider: buildStubDirProvider({ kind: 'local-pty' }),
        }),
        buildMockExecutionTarget({
          id: 'box',
          kind: box.kind,
          identity: 'test:box',
          provider: box,
        }),
      ],
    }),
  });

  createStubBin(ctx.directory, 'git', {
    script: `#!/bin/sh\necho ran >> '${join(ctx.directory, 'git-ran')}'\nexit 1\n`,
  });

  updateEnv('PATH', `${ctx.directory}:${process.env['PATH'] ?? ''}`);

  await daemon.client
    .sendRequest('session.spawn', {
      cwd: join(ctx.directory, 'box', 'ws-path'),
      target: 'box',
      workspace: { kind: 'path', path: ctx.work },
    })
    .catch(() => null);

  expect(existsSync(join(ctx.directory, 'git-ran'))).toBeTrue();
});

test('it refuses a checkout spawn under an invalid transport list before any git runs', async () => {
  const ctx = await setupTest();

  const box = buildStubDirProvider();

  const daemon = await ctx.startDaemon({
    prefix: 'atc-workspace-daemon-',
    options: () => ({
      adapter: buildMockAgentAdapter(),
      gitTransports: {
        invalid:
          "workspaces.gitTransports holds 'ext', which atc never allows because it runs a command or reads a descriptor on the daemon host; the daemon runs no git until it is fixed",
      },
      targets: [
        buildMockExecutionTarget({
          id: 'local',
          kind: 'local-pty',
          identity: 'test:local',
          provider: buildStubDirProvider({ kind: 'local-pty' }),
        }),
        buildMockExecutionTarget({
          id: 'box',
          kind: box.kind,
          identity: 'test:box',
          provider: box,
        }),
      ],
    }),
  });

  createStubBin(ctx.directory, 'git', {
    script: `#!/bin/sh\necho ran >> '${join(ctx.directory, 'git-ran')}'\nexit 1\n`,
  });

  updateEnv('PATH', `${ctx.directory}:${process.env['PATH'] ?? ''}`);

  const refused = daemon.client.sendRequest('session.spawn', {
    cwd: join(ctx.directory, 'box', 'ws-path'),
    target: 'box',
    workspace: { kind: 'path', path: ctx.work },
  });

  await refused.catch(() => null);

  await expect(refused).rejects.toMatchObject({
    code: 'git_transports_invalid',
    message:
      "workspaces.gitTransports in config.json is invalid, so the daemon runs no git: workspaces.gitTransports holds 'ext', which atc never allows because it runs a command or reads a descriptor on the daemon host; the daemon runs no git until it is fixed",
  });

  expect(existsSync(join(ctx.directory, 'git-ran'))).toBeFalse();
  expect(box.calls).toStrictEqual([]);
});

test('it spawns a local session under an invalid transport list', async () => {
  const ctx = await setupTest();

  const daemon = await ctx.startDaemon({
    prefix: 'atc-workspace-daemon-',
    options: () => ({
      adapter: buildMockAgentAdapter(),
      gitTransports: {
        invalid:
          "workspaces.gitTransports holds 'ext', which atc never allows because it runs a command or reads a descriptor on the daemon host; the daemon runs no git until it is fixed",
      },
      targets: [
        buildMockExecutionTarget({
          id: 'local',
          kind: 'local-pty',
          identity: 'test:local',
          provider: buildStubDirProvider({ kind: 'local-pty' }),
        }),
        buildMockExecutionTarget({
          id: 'box',
          kind: 'fixture-dir',
          identity: 'test:box',
          provider: buildStubDirProvider(),
        }),
      ],
    }),
  });

  const spawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    target: 'local',
  });

  expect(spawned).toMatchObject({ session: { cwd: daemon.directory } });
});

test('it spawns a local session in a directory outside git under an invalid transport list', async () => {
  const ctx = await setupTest();

  const daemon = await ctx.startDaemon({
    prefix: 'atc-workspace-daemon-',
    options: () => ({
      adapter: buildMockAgentAdapter(),
      gitTransports: {
        invalid:
          "workspaces.gitTransports holds 'ext', which atc never allows because it runs a command or reads a descriptor on the daemon host; the daemon runs no git until it is fixed",
      },
      targets: [
        buildMockExecutionTarget({
          id: 'local',
          kind: 'local-pty',
          identity: 'test:local',
          provider: buildStubDirProvider({ kind: 'local-pty' }),
        }),
        buildMockExecutionTarget({
          id: 'box',
          kind: 'fixture-dir',
          identity: 'test:box',
          provider: buildStubDirProvider(),
        }),
      ],
    }),
  });

  mkdirSync(join(daemon.directory, 'loose'));

  const spawned = await daemon.client.sendRequest('session.spawn', {
    cwd: join(daemon.directory, 'loose'),
    target: 'local',
    workspace: { kind: 'path', path: join(daemon.directory, 'loose') },
  });

  expect(spawned).toMatchObject({ session: { cwd: join(daemon.directory, 'loose') } });
});

test.each([
  ['a credentialRef the config does not list', new Map<string, readonly string[]>()],
  [
    'a credentialRef the config lists for another host',
    new Map([['ATC_TEST_WORKSPACE_CRED', ['git.example.test']]]),
  ],
])('it refuses a git spawn with %s before any git runs', async (_case, gitCredentials) => {
  const ctx = await setupTest();

  const box = buildStubDirProvider();

  updateEnv('ATC_TEST_WORKSPACE_CRED', 'fixture-not-a-secret');

  const daemon = await ctx.startDaemon({
    prefix: 'atc-workspace-daemon-',
    options: () => ({
      adapter: buildMockAgentAdapter(),
      gitCredentials,
      targets: [
        buildMockExecutionTarget({
          id: 'local',
          kind: 'local-pty',
          identity: 'test:local',
          provider: buildStubDirProvider({ kind: 'local-pty' }),
        }),
        buildMockExecutionTarget({
          id: 'box',
          kind: box.kind,
          identity: 'test:box',
          provider: box,
        }),
      ],
    }),
  });

  createStubBin(daemon.directory, 'git', {
    script: `#!/bin/sh\necho ran >> '${join(daemon.directory, 'git-ran')}'\nexit 1\n`,
  });

  updateEnv('PATH', `${daemon.directory}:${process.env['PATH'] ?? ''}`);

  const refused = daemon.client.sendRequest('session.spawn', {
    cwd: join(ctx.directory, 'box', 'ws'),
    target: 'box',
    workspace: {
      kind: 'git',
      url: 'https://example.com/app.git',
      ref: 'main',
      credentialRef: { kind: 'env', name: 'ATC_TEST_WORKSPACE_CRED' },
    },
  });

  await refused.catch(() => null);

  await expect(refused).rejects.toMatchObject({ code: 'bad_args' });

  expect(existsSync(join(daemon.directory, 'git-ran'))).toBeFalse();
  expect(box.calls).toStrictEqual([]);
});

test.each([
  ['a credentialRef the config does not list', new Map<string, readonly string[]>()],
  [
    'a credentialRef the config lists for another host',
    new Map([['ATC_TEST_WORKSPACE_CRED', ['git.example.test']]]),
  ],
])('it refuses a probe with %s before any git runs', async (_case, gitCredentials) => {
  const ctx = await setupTest();

  const box = buildStubDirProvider();

  updateEnv('ATC_TEST_WORKSPACE_CRED', 'fixture-not-a-secret');

  const daemon = await ctx.startDaemon({
    prefix: 'atc-workspace-daemon-',
    options: () => ({
      adapter: buildMockAgentAdapter(),
      gitCredentials,
      targets: [
        buildMockExecutionTarget({
          id: 'local',
          kind: 'local-pty',
          identity: 'test:local',
          provider: buildStubDirProvider({ kind: 'local-pty' }),
        }),
        buildMockExecutionTarget({
          id: 'box',
          kind: box.kind,
          identity: 'test:box',
          provider: box,
        }),
      ],
    }),
  });

  createStubBin(daemon.directory, 'git', {
    script: `#!/bin/sh\necho ran >> '${join(daemon.directory, 'git-ran')}'\nexit 1\n`,
  });

  updateEnv('PATH', `${daemon.directory}:${process.env['PATH'] ?? ''}`);

  const refused = daemon.client.sendRequest('git.probe', {
    url: 'https://example.com/app.git',
    target: 'box',
    credentialRef: { kind: 'env', name: 'ATC_TEST_WORKSPACE_CRED' },
  });

  await refused.catch(() => null);

  await expect(refused).rejects.toMatchObject({ code: 'bad_args' });

  expect(existsSync(join(daemon.directory, 'git-ran'))).toBeFalse();
});
