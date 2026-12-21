import { expect, test } from 'bun:test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { GitCredentialHosts } from '@atc/config';
import { createStepTimer } from '@atc/core';
import { buildStubClock } from '@atc/core/test-utils/build-stub-clock';
import { createGitFixture } from '@atc/core/test-utils/create-git-fixture';
import type { CloneSourceRequest, ExecutionProvider } from '@atc/plugin-api';
import { runLocalCommand } from '@atc/plugin-api/test-utils/run-local-command';
import { createMigratedStateDB } from '@atc/store/test-utils/create-migrated-state-db';
import { openTestStateStore } from '@atc/store/test-utils/open-test-state-store';
import { toSessionID } from '@atcx/contract';
import type { SpawnWorkspaceSource } from '@atcx/contract';
import { registerTestCleanup, updateEnv, waitFor } from '@zgeoff/testing';
import { createTempDir } from '@zgeoff/testing/fs';
import { $ } from 'bun';
import { buildStubLocalProvider } from '../test-utils/build-stub-local-provider';
import { startGitHTTPServer } from '../test-utils/start-git-http-server';
import { EMPTY_DIR_SCRIPT } from './empty-guest-directory';
import { materializeWorkspace } from './materialize-workspace';

async function setupTest() {
  const temporaryDirectory = createTempDir('atc-checkout-');
  const scratch = join(temporaryDirectory.path, 'scratch');
  const dbPath = join(temporaryDirectory.path, 'state.db');

  mkdirSync(scratch);
  createMigratedStateDB(dbPath);

  const store = await openTestStateStore(dbPath);

  registerTestCleanup(() => store.stop());

  const git = await createGitFixture({ prefix: 'atc-checkout-git-' });

  // The mirror is a bare copy that only a git server reaches, so a clone from it is visible.
  const mirror = join(git.directory, 'mirror.git');

  await $`git clone --quiet --bare ${git.upstream} ${mirror}`.env(git.env).quiet();
  await $`git config maintenance.auto false`.env(git.env).cwd(mirror).quiet();

  const server = startGitHTTPServer(
    git.directory,
    {
      ...git.env,
      GIT_CONFIG_COUNT: '1',
      GIT_CONFIG_KEY_0: 'uploadpack.allowFilter',
      GIT_CONFIG_VALUE_0: 'true',
    },
    { open: true },
  );

  const logs: string[] = [];
  const timer = createStepTimer();
  const directory = join(scratch, 'ws');
  const mirrorURL = `${server.url}mirror.git`;

  const materialize = (
    options: {
      readonly ref?: string;
      readonly source?: SpawnWorkspaceSource;
      readonly cloneOnTarget?: boolean;
      readonly gitTransports?: readonly string[];
      readonly gitCredentials?: GitCredentialHosts;
      readonly clock?: ReturnType<typeof buildStubClock>;
      readonly cloneSource?: ExecutionProvider['cloneSource'];
      readonly runCommand?: ExecutionProvider['runCommand'];
    } = {},
  ) => {
    const cloneOnTarget = options.cloneOnTarget ?? true;

    const provider = buildStubLocalProvider({
      cloneOnTarget,
      ...(options.cloneSource === undefined ? {} : { cloneSource: options.cloneSource }),
      ...(options.runCommand === undefined ? {} : { runCommand: options.runCommand }),
    });

    const result = materializeWorkspace(
      {
        sessionID: toSessionID('s-1'),
        target: 'box',
        directory,
        source: options.source ?? {
          kind: 'git',
          url: git.upstream,
          ref: options.ref ?? 'main',
        },
        inPlace: false,
      },
      {
        requireProvider: () => provider,
        store,
        log: (line) => {
          if (!line.startsWith('atc: debug:')) {
            logs.push(line);
          }
        },
        readyHost: () => Promise.resolve({ host: 'h', directory }),
        removeClaim: () => Promise.resolve(true),
        stagingRoot: scratch,
        gitTransports: options.gitTransports ?? ['file'],
        gitCredentials: options.gitCredentials ?? new Map(),
        cloneOnTarget,
        timer,
        ...(options.clock === undefined ? {} : { clock: options.clock }),
      },
    );

    return { provider, result };
  };

  const pushMirrorCommit = async (
    files: Readonly<Record<string, string>>,
    branch: string,
  ): Promise<string> => {
    await $`git checkout -q -b ${branch}`.env(git.env).cwd(git.work).quiet();

    for (const [name, content] of Object.entries(files)) {
      writeFileSync(join(git.work, name), content);
    }

    await $`git add -A && git commit -q -m extra`.env(git.env).cwd(git.work).quiet();
    await $`git push -q ${mirror} ${branch}`.env(git.env).cwd(git.work).quiet();

    const sha = await $`git rev-parse HEAD`.env(git.env).cwd(git.work).text();

    return sha.trim();
  };

  return {
    git,
    server,
    logs,
    timer,
    mirrorURL,
    mirror,
    materialize,
    pushMirrorCommit,
    readConfig: () => $`git config --list`.env(git.env).cwd(directory).text(),
    readHead: async () => {
      const head = await $`git rev-parse HEAD`.env(git.env).cwd(directory).text();

      return head.trim();
    },
  };
}

test('it clones from the source URL with origin set to the repository URL and skips the ref lookup', async () => {
  const ctx = await setupTest();

  // The branch exists only in the mirror, so a ref lookup against the repository would refuse it.
  const sha = await ctx.pushMirrorCommit({ 'extra.txt': 'x\n' }, 'only-in-mirror');

  const run = ctx.materialize({
    ref: 'only-in-mirror',
    cloneSource: () =>
      Promise.resolve({
        ok: true,
        url: ctx.mirrorURL,
        sha,
        branch: 'only-in-mirror',
      }),
  });

  const materialized = await run.result;
  const config = await ctx.readConfig();
  const head = await ctx.readHead();

  expect(materialized).toMatchObject({
    kind: 'ready',
    workspace: { sha },
    branch: 'only-in-mirror',
  });

  expect(head).toBe(sha);
  expect(config).toInclude(`remote.origin.url=${ctx.git.upstream}\n`);
  expect(config).not.toInclude(ctx.server.url);
  expect(ctx.server.requests).not.toBeEmpty();
  expect(ctx.timer.formatSteps()).toInclude('clone-source');
  expect(ctx.timer.formatSteps()).not.toInclude('guest-clone');
  expect(ctx.logs).toStrictEqual([]);
});

test('it clones as it does today when the provider defines no cloneSource', async () => {
  const ctx = await setupTest();

  const run = ctx.materialize();

  const materialized = await run.result;
  const config = await ctx.readConfig();

  expect(materialized).toMatchObject({
    kind: 'ready',
    workspace: { sha: ctx.git.sha },
  });

  expect(config).toInclude(`remote.origin.url=${ctx.git.upstream}\n`);
  expect(ctx.server.requests).toStrictEqual([]);
  expect(ctx.timer.formatSteps()).toInclude('guest-clone');
  expect(ctx.timer.formatSteps()).not.toInclude('clone-source');
});

test('it uploads from the daemon when the provider defines no cloneSource and both the clone and the cleanup fail', async () => {
  const ctx = await setupTest();

  const run = ctx.materialize({
    runCommand: (spec) => {
      if (spec.argv.includes(EMPTY_DIR_SCRIPT)) {
        return Promise.resolve({ exitCode: 1, stdout: '', stderr: 'permission denied\n' });
      }

      return spec.argv.some((arg) => arg.includes('--filter=blob:none'))
        ? Promise.resolve({ exitCode: 128, stdout: '', stderr: 'fatal: no route\n' })
        : runLocalCommand(spec);
    },
  });

  const materialized = await run.result;

  expect(materialized).toMatchObject({
    kind: 'ready',
    workspace: { sha: ctx.git.sha },
  });

  expect(run.provider.transfers).toHaveLength(1);
});

test("it takes today's path when the provider answers with no source, and logs the reason without URL secrets", async () => {
  const ctx = await setupTest();

  const run = ctx.materialize({
    cloneSource: () =>
      Promise.resolve({
        ok: false,
        reason: 'cannot reach https://ada:hunter2@mirror.test/x.git?token=abc123#frag',
      }),
  });

  const materialized = await run.result;

  expect(materialized).toMatchObject({
    kind: 'ready',
    workspace: { sha: ctx.git.sha },
  });

  expect(ctx.server.requests).toStrictEqual([]);

  expect(ctx.logs).toStrictEqual([
    "atc: workspace for session s-1 falls back to the repository's own URL: the provider gave no clone source: cannot reach https://mirror.test/x.git",
  ]);
});

test("it takes today's path when cloneSource throws", async () => {
  const ctx = await setupTest();

  const run = ctx.materialize({
    cloneSource: () => Promise.reject(new Error('socket closed')),
  });

  const materialized = await run.result;

  expect(materialized).toMatchObject({
    kind: 'ready',
    workspace: { sha: ctx.git.sha },
  });

  expect(ctx.logs).toStrictEqual([
    "atc: workspace for session s-1 falls back to the repository's own URL: the provider gave no clone source: the provider threw: socket closed",
  ]);
});

test("it takes today's path when cloneSource takes longer than 10 seconds", async () => {
  const ctx = await setupTest();

  const clock = buildStubClock(0);

  const run = ctx.materialize({
    clock,
    cloneSource: () => new Promise(() => {}),
  });

  await waitFor(() => {
    expect(clock.collectPending()).toStrictEqual([10_000]);
  });

  clock.advance(10_000);

  const materialized = await run.result;

  expect(materialized).toMatchObject({
    kind: 'ready',
    workspace: { sha: ctx.git.sha },
  });

  expect(ctx.logs).toStrictEqual([
    "atc: workspace for session s-1 falls back to the repository's own URL: the provider gave no clone source: the provider took over 10000 ms",
  ]);
});

test("it takes today's path when the source fails a check", async () => {
  const ctx = await setupTest();

  const run = ctx.materialize({
    cloneSource: () =>
      Promise.resolve({
        ok: true,
        url: `http://ada:hunter2@${new URL(ctx.server.url).host}/mirror.git`,
        sha: ctx.git.sha,
        branch: 'main',
      }),
  });

  const materialized = await run.result;

  expect(materialized).toMatchObject({
    kind: 'ready',
    workspace: { sha: ctx.git.sha },
  });

  expect(ctx.server.requests).toStrictEqual([]);

  expect(ctx.logs).toStrictEqual([
    "atc: workspace for session s-1 falls back to the repository's own URL: the clone source was refused, since its URL is not a plain git, http or https URL",
  ]);
});

test('it clones the accepted commit from the repository URL, with no ref lookup, when the clone from the source fails', async () => {
  const ctx = await setupTest();

  // The branch moves on after the source answered, so a ref lookup would land on the newer commit.
  writeFileSync(join(ctx.git.work, 'README.md'), 'moved\n');

  await $`git commit -q -am moved && git push -q origin main`
    .env(ctx.git.env)
    .cwd(ctx.git.work)
    .quiet();

  const run = ctx.materialize({
    cloneSource: () =>
      Promise.resolve({
        ok: true,
        url: `${ctx.server.url}missing.git`,
        sha: ctx.git.sha,
        branch: 'main',
      }),
  });

  const materialized = await run.result;
  const config = await ctx.readConfig();
  const head = await ctx.readHead();

  expect(materialized).toMatchObject({
    kind: 'ready',
    workspace: { sha: ctx.git.sha },
    branch: 'main',
  });

  expect(head).toBe(ctx.git.sha);
  expect(config).toInclude(`remote.origin.url=${ctx.git.upstream}\n`);
  expect(ctx.timer.formatSteps()).toInclude('clone-source');
  expect(ctx.timer.formatSteps()).toInclude('guest-clone');

  expect(ctx.logs).toStrictEqual([
    expect.stringContaining(
      "atc: workspace for session s-1 falls back to the repository's own URL: the clone from the clone source failed: ",
    ),
  ]);
});

test('it clones from the repository URL when the run of the clone from the source fails', async () => {
  const ctx = await setupTest();

  const run = ctx.materialize({
    cloneSource: () =>
      Promise.resolve({
        ok: true,
        url: ctx.mirrorURL,
        sha: ctx.git.sha,
        branch: 'main',
      }),
    runCommand: (spec) =>
      spec.argv.includes(ctx.mirrorURL)
        ? Promise.reject(new Error('the host went away'))
        : runLocalCommand(spec),
  });

  const materialized = await run.result;

  expect(materialized).toMatchObject({
    kind: 'ready',
    workspace: { sha: ctx.git.sha },
  });

  expect(ctx.logs).toStrictEqual([
    "atc: workspace for session s-1 falls back to the repository's own URL: the clone from the clone source failed: the host went away",
  ]);
});

test('it uploads from the daemon when the clone from the source and the clone from the repository both fail', async () => {
  const ctx = await setupTest();

  const run = ctx.materialize({
    cloneSource: () =>
      Promise.resolve({
        ok: true,
        url: ctx.mirrorURL,
        sha: ctx.git.sha,
        branch: 'main',
      }),
    runCommand: (spec) =>
      spec.argv.some((arg) => arg.includes('--filter=blob:none'))
        ? Promise.resolve({
            exitCode: 128,
            stdout: '',
            stderr: 'fatal: no route\n',
          })
        : runLocalCommand(spec),
  });

  const materialized = await run.result;

  expect(materialized).toMatchObject({
    kind: 'ready',
    workspace: { sha: ctx.git.sha },
  });

  expect(run.provider.transfers).toHaveLength(1);

  expect(ctx.logs).toStrictEqual([
    expect.stringContaining('the clone from the clone source failed: fatal: no route'),
    expect.stringContaining('so the daemon uploads it: fatal: no route'),
  ]);
});

test('it fails the spawn without a fallback when the clone from the source holds submodules', async () => {
  const ctx = await setupTest();
  const sha = await ctx.pushMirrorCommit({ '.gitmodules': '' }, 'with-submodule');

  const run = ctx.materialize({
    ref: 'with-submodule',
    cloneSource: () =>
      Promise.resolve({
        ok: true,
        url: ctx.mirrorURL,
        sha,
        branch: 'with-submodule',
      }),
  });

  expect(run.result).rejects.toMatchObject({
    code: 'has_submodules',
    data: { phase: 'cloning' },
  });

  await run.result.catch(() => {});

  expect(
    run.provider.commands.filter((spec) =>
      spec.argv.some((arg) => arg.includes('--filter=blob:none')),
    ),
  ).toHaveLength(1);

  expect(ctx.logs).toSatisfyAll((line: string) => !line.includes('falls back'));
});

test('it fails the spawn without a fallback when the clone from the source holds LFS files', async () => {
  const ctx = await setupTest();

  const sha = await ctx.pushMirrorCommit(
    {
      '.gitattributes': 'big.bin filter=lfs diff=lfs merge=lfs -text\n',
      'big.bin': 'pointer\n',
    },
    'with-lfs',
  );

  const run = ctx.materialize({
    ref: 'with-lfs',
    cloneSource: () =>
      Promise.resolve({
        ok: true,
        url: ctx.mirrorURL,
        sha,
        branch: 'with-lfs',
      }),
  });

  expect(run.result).rejects.toMatchObject({
    code: 'lfs_unsupported',
    data: { phase: 'cloning' },
  });

  await run.result.catch(() => {});

  expect(
    run.provider.commands.filter((spec) =>
      spec.argv.some((arg) => arg.includes('--filter=blob:none')),
    ),
  ).toHaveLength(1);
});

test('it asks the provider with the ref and the pinned commit', async () => {
  const ctx = await setupTest();

  const requests: CloneSourceRequest[] = [];

  const run = ctx.materialize({
    source: {
      kind: 'git',
      url: ctx.git.upstream,
      ref: 'main',
      sha: ctx.git.sha,
    },
    cloneSource: (request) => {
      requests.push(request);

      return Promise.resolve({
        ok: true,
        url: ctx.mirrorURL,
        sha: ctx.git.sha,
        branch: 'main',
      });
    },
  });

  await run.result;

  expect(requests).toStrictEqual([{ url: ctx.git.upstream, ref: 'main', sha: ctx.git.sha }]);
});

test('it does not ask the provider when the host does not clone on the target', async () => {
  const ctx = await setupTest();

  const requests: CloneSourceRequest[] = [];

  const run = ctx.materialize({
    cloneOnTarget: false,
    cloneSource: (request) => {
      requests.push(request);

      return Promise.resolve({
        ok: true,
        url: ctx.mirrorURL,
        sha: ctx.git.sha,
        branch: 'main',
      });
    },
  });

  const materialized = await run.result;

  expect(materialized).toMatchObject({
    kind: 'ready',
    workspace: { sha: ctx.git.sha },
  });

  expect(requests).toStrictEqual([]);
  expect(ctx.server.requests).toStrictEqual([]);
});

test('it does not ask the provider for a path source', async () => {
  const ctx = await setupTest();

  const requests: CloneSourceRequest[] = [];

  const run = ctx.materialize({
    source: { kind: 'path', path: ctx.git.work },
    cloneSource: (request) => {
      requests.push(request);

      return Promise.resolve({
        ok: true,
        url: ctx.mirrorURL,
        sha: ctx.git.sha,
        branch: 'main',
      });
    },
  });

  await run.result;

  expect(requests).toStrictEqual([]);
  expect(ctx.server.requests).toStrictEqual([]);
});

test('it does not ask the provider for a source that has a credential', async () => {
  const ctx = await setupTest();

  const requests: CloneSourceRequest[] = [];

  const host = new URL(ctx.server.url).host;

  updateEnv('ATC_TEST_CHECKOUT_TOKEN', 'tok-5d21');

  const run = ctx.materialize({
    source: {
      kind: 'git',
      url: `${ctx.server.url}upstream.git`,
      ref: 'main',
      credentialRef: { kind: 'env', name: 'ATC_TEST_CHECKOUT_TOKEN' },
    },
    gitTransports: ['file', 'http'],
    gitCredentials: new Map([['ATC_TEST_CHECKOUT_TOKEN', [host]]]),
    cloneSource: (request) => {
      requests.push(request);

      return Promise.resolve({
        ok: true,
        url: ctx.mirrorURL,
        sha: ctx.git.sha,
        branch: 'main',
      });
    },
  });

  const materialized = await run.result;

  expect(materialized).toMatchObject({
    kind: 'ready',
    workspace: { sha: ctx.git.sha },
  });

  expect(requests).toStrictEqual([]);
  expect(ctx.server.requests).not.toContain('/mirror.git/info/refs?service=git-upload-pack');

  expect(ctx.logs).toStrictEqual([
    "atc: workspace for session s-1 is uploaded from the daemon, since its source credential stays on the daemon's host",
  ]);
});

test('it clones the accepted commit from the source when a branch carries the name of that commit', async () => {
  const ctx = await setupTest();

  writeFileSync(join(ctx.git.work, 'README.md'), 'moved\n');

  await $`git commit -q -am moved`.env(ctx.git.env).cwd(ctx.git.work).quiet();
  await $`git branch ${ctx.git.sha}`.env(ctx.git.env).cwd(ctx.git.work).quiet();
  await $`git push -q ${ctx.mirror} ${ctx.git.sha} main`.env(ctx.git.env).cwd(ctx.git.work).quiet();
  await $`git symbolic-ref HEAD refs/heads/${ctx.git.sha}`.env(ctx.git.env).cwd(ctx.mirror).quiet();

  const run = ctx.materialize({
    ref: ctx.git.sha,
    cloneSource: () =>
      Promise.resolve({
        ok: true,
        url: ctx.mirrorURL,
        sha: ctx.git.sha,
        branch: null,
      }),
  });

  const materialized = await run.result;
  const head = await ctx.readHead();

  expect(materialized).toMatchObject({
    kind: 'ready',
    workspace: { sha: ctx.git.sha },
  });

  expect(head).toBe(ctx.git.sha);
  expect(ctx.server.requests).not.toBeEmpty();
  expect(ctx.timer.formatSteps()).toInclude('clone-source');
  expect(ctx.timer.formatSteps()).not.toInclude('guest-clone');
  expect(ctx.logs).toStrictEqual([]);
});

test('it falls back to the repository URL when the source serves a branch named like the accepted commit and lacks the commit', async () => {
  const ctx = await setupTest();

  // A copy that holds an unrelated commit under a branch named like the accepted commit.
  const copy = join(ctx.git.directory, 'copy.git');
  const emptyTree = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';

  await $`git init -q --bare ${copy}`.env(ctx.git.env).quiet();

  const unrelated = await $`git commit-tree -m unrelated ${emptyTree}`
    .env(ctx.git.env)
    .cwd(ctx.git.work)
    .text()
    .then((text) => text.trim());

  await $`git push -q ${copy} ${unrelated}:refs/heads/${ctx.git.sha}`
    .env(ctx.git.env)
    .cwd(ctx.git.work)
    .quiet();

  await $`git symbolic-ref HEAD refs/heads/${ctx.git.sha}`.env(ctx.git.env).cwd(copy).quiet();

  const run = ctx.materialize({
    ref: ctx.git.sha,
    cloneSource: () =>
      Promise.resolve({
        ok: true,
        url: `${ctx.server.url}copy.git`,
        sha: ctx.git.sha,
        branch: null,
      }),
  });

  const materialized = await run.result;
  const head = await ctx.readHead();

  expect(materialized).toMatchObject({
    kind: 'ready',
    workspace: { sha: ctx.git.sha },
  });

  expect(head).toBe(ctx.git.sha);
  expect(ctx.server.requests).toContain('/copy.git/info/refs?service=git-upload-pack');
  expect(ctx.timer.formatSteps()).toInclude('clone-source');
  expect(ctx.timer.formatSteps()).toInclude('guest-clone');

  expect(ctx.logs).toStrictEqual([
    expect.stringContaining('the clone from the clone source failed: '),
  ]);
});

test('it uploads from the daemon, with no message that holds a URL secret, when the clone from the repository throws after the source failed', async () => {
  const ctx = await setupTest();

  const run = ctx.materialize({
    cloneSource: () =>
      Promise.resolve({
        ok: true,
        url: ctx.mirrorURL,
        sha: ctx.git.sha,
        branch: 'main',
      }),
    runCommand: (spec) => {
      if (spec.argv.includes(ctx.mirrorURL)) {
        return Promise.resolve({
          exitCode: 128,
          stdout: '',
          stderr: 'fatal: no route\n',
        });
      }

      return spec.argv.some((arg) => arg.includes('--filter=blob:none'))
        ? Promise.reject(new Error('cannot run https://ada:hunter2@host.test/x.git?token=abc123'))
        : runLocalCommand(spec);
    },
  });

  const materialized = await run.result;

  expect(materialized).toMatchObject({
    kind: 'ready',
    workspace: { sha: ctx.git.sha },
  });

  expect(run.provider.transfers).toHaveLength(1);
  expect(ctx.logs).toSatisfyAll((line: string) => !line.includes('hunter2'));
  expect(ctx.logs).toSatisfyAll((line: string) => !line.includes('abc123'));

  expect(ctx.logs).toStrictEqual([
    expect.stringContaining('the clone from the clone source failed: fatal: no route'),
    expect.stringContaining('so the daemon uploads it: cannot run https://host.test/x.git'),
  ]);
});

test('it uploads with no repository clone when the host cannot empty the workspace after the source failed', async () => {
  const ctx = await setupTest();

  const run = ctx.materialize({
    source: { kind: 'git', url: `${ctx.server.url}upstream.git`, ref: 'main' },
    gitTransports: ['file', 'http'],
    cloneSource: () =>
      Promise.resolve({
        ok: true,
        url: ctx.mirrorURL,
        sha: ctx.git.sha,
        branch: 'main',
      }),
    runCommand: (spec) => {
      if (spec.argv.includes(ctx.mirrorURL)) {
        return Promise.resolve({ exitCode: 128, stdout: '', stderr: 'fatal: no route\n' });
      }

      return spec.argv.includes('find "$1" -mindepth 1 -delete')
        ? Promise.resolve({ exitCode: 1, stdout: '', stderr: 'permission denied\n' })
        : runLocalCommand(spec);
    },
  });

  const finished = await run.result;

  expect(finished).toMatchObject({
    kind: 'ready',
    workspace: { sha: ctx.git.sha },
  });

  expect(
    run.provider.commands.filter(
      (spec) =>
        spec.argv.some((arg) => arg.includes('--filter=blob:none')) &&
        !spec.argv.includes(ctx.mirrorURL),
    ),
  ).toHaveLength(0);

  expect(ctx.logs).toContainEqual(expect.stringContaining('permission denied'));
});

test('it uploads with no message that holds a URL secret when the clone from the repository and the cleanup both throw', async () => {
  const ctx = await setupTest();

  const run = ctx.materialize({
    source: { kind: 'git', url: `${ctx.server.url}upstream.git`, ref: 'main' },
    gitTransports: ['file', 'http'],
    cloneSource: () =>
      Promise.resolve({
        ok: true,
        url: ctx.mirrorURL,
        sha: ctx.git.sha,
        branch: 'main',
      }),
    runCommand: (spec) => {
      if (spec.argv.includes(ctx.mirrorURL)) {
        return Promise.resolve({ exitCode: 128, stdout: '', stderr: 'fatal: no route\n' });
      }

      return spec.argv.some((arg) => arg.includes('--filter=blob:none')) ||
        spec.argv.includes('find "$1" -mindepth 1 -delete')
        ? Promise.reject(new Error('cannot run https://ada:hunter2@host.test/x.git?token=abc123'))
        : runLocalCommand(spec);
    },
  });

  const finished = await run.result;

  expect(finished).toMatchObject({ kind: 'ready' });
  expect(ctx.logs).toSatisfyAll((line: string) => !/hunter2|abc123/u.test(line));
});

test('it uploads when the repository clone exits nonzero and the host cannot empty the workspace', async () => {
  const ctx = await setupTest();

  const run = ctx.materialize({
    source: { kind: 'git', url: `${ctx.server.url}upstream.git`, ref: 'main' },
    gitTransports: ['file', 'http'],
    cloneSource: () =>
      Promise.resolve({
        ok: true,
        url: ctx.mirrorURL,
        sha: ctx.git.sha,
        branch: 'main',
      }),
    runCommand: (spec) => {
      if (spec.argv.some((arg) => arg.includes('--filter=blob:none'))) {
        return Promise.resolve({ exitCode: 128, stdout: '', stderr: 'fatal: no route\n' });
      }

      return spec.argv.includes('find "$1" -mindepth 1 -delete')
        ? Promise.resolve({ exitCode: 1, stdout: '', stderr: 'permission denied\n' })
        : runLocalCommand(spec);
    },
  });

  const finished = await run.result;

  expect(finished).toMatchObject({
    kind: 'ready',
    workspace: { sha: ctx.git.sha },
  });
});

test('it runs no ref lookup in the upload after both clones in the host fail', async () => {
  const baseline = await setupTest();

  const baselineRun = baseline.materialize({
    cloneOnTarget: false,
    source: {
      kind: 'git',
      url: `${baseline.server.url}upstream.git`,
      ref: 'main',
    },
    gitTransports: ['file', 'http'],
  });

  await baselineRun.result;

  const ctx = await setupTest();

  const run = ctx.materialize({
    source: { kind: 'git', url: `${ctx.server.url}upstream.git`, ref: 'main' },
    gitTransports: ['file', 'http'],
    cloneSource: () =>
      Promise.resolve({
        ok: true,
        url: ctx.mirrorURL,
        sha: ctx.git.sha,
        branch: 'main',
      }),
    runCommand: (spec) =>
      spec.argv.some((arg) => arg.includes('--filter=blob:none'))
        ? Promise.resolve({
            exitCode: 128,
            stdout: '',
            stderr: 'fatal: no route\n',
          })
        : runLocalCommand(spec),
  });

  const materialized = await run.result;

  expect(materialized).toMatchObject({
    kind: 'ready',
    workspace: { sha: ctx.git.sha },
    branch: 'main',
  });

  const listing = '/upstream.git/info/refs?service=git-upload-pack';
  const baselineListings = baseline.server.requests.filter((path) => path === listing);
  const listings = ctx.server.requests.filter((path) => path === listing);

  expect(listings).toHaveLength(baselineListings.length - 1);
});
