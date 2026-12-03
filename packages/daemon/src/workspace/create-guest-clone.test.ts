import { expect, test } from 'bun:test';
import { mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createGitFixture } from '@atc/core/test-utils/create-git-fixture';
import { runLocalCommand } from '@atc/plugin-api/test-utils/run-local-command';
import { $ } from 'bun';
import { buildStubMemoryProvider } from '../test-utils/build-stub-memory-provider';
import { createGuestClone } from './create-guest-clone';

async function setupTest() {
  const fixture = await createGitFixture({ prefix: 'atc-guest-clone-' });

  const directory = join(fixture.directory, 'ws');

  mkdirSync(directory);

  return {
    directory,
    env: fixture.env,
    upstream: fixture.upstream,
    work: fixture.work,
    sha: fixture.sha,
    provider: buildStubMemoryProvider({ kind: 'local-pty', runCommand: runLocalCommand }),
  };
}

test('it checks out the pinned commit detached when no branch is given', async () => {
  const ctx = await setupTest();

  const clone = await createGuestClone(ctx.provider, {
    host: 'h',
    directory: ctx.directory,
    url: ctx.upstream,
    originURL: ctx.upstream,
    sha: ctx.sha,
    branch: null,
    transports: ['file'],
  });

  const head = await $`git rev-parse HEAD`.env(ctx.env).cwd(ctx.directory).text();
  const branch = await $`git rev-parse --abbrev-ref HEAD`.env(ctx.env).cwd(ctx.directory).text();

  expect(clone).toStrictEqual({ ok: true });
  expect(head.trim()).toBe(ctx.sha);
  expect(branch.trim()).toBe('HEAD');
});

test('it empties the directory and returns the reason when the clone fails', async () => {
  const ctx = await setupTest();

  const clone = await createGuestClone(ctx.provider, {
    host: 'h',
    directory: ctx.directory,
    url: ctx.upstream,
    originURL: ctx.upstream,
    sha: ctx.sha,
    branch: 'main',
    transports: ['https'],
  });

  expect(clone).toMatchObject({ ok: false, reason: "fatal: transport 'file' not allowed" });
  expect(readdirSync(ctx.directory)).toStrictEqual([]);
});

test('it empties the directory and returns the reason when the pinned commit is not upstream', async () => {
  const ctx = await setupTest();

  const clone = await createGuestClone(ctx.provider, {
    host: 'h',
    directory: ctx.directory,
    url: ctx.upstream,
    originURL: ctx.upstream,
    sha: '0123456789abcdef0123456789abcdef01234567',
    branch: null,
    transports: ['file'],
  });

  expect(clone).toMatchObject({ ok: false });
  expect(readdirSync(ctx.directory)).toStrictEqual([]);
});

test('it sets origin to the source URL and keeps the URL it cloned from out of the config', async () => {
  const ctx = await setupTest();

  const copy = join(ctx.directory, '..', 'copy.git');

  await $`git clone --quiet --bare ${ctx.upstream} ${copy}`.env(ctx.env).quiet();

  const clone = await createGuestClone(ctx.provider, {
    host: 'h',
    directory: ctx.directory,
    url: copy,
    originURL: 'https://example.test/widgets.git',
    sha: ctx.sha,
    branch: 'main',
    transports: ['file'],
  });

  const config = await $`git config --list`.env(ctx.env).cwd(ctx.directory).text();

  expect(clone).toStrictEqual({ ok: true });
  expect(config).toInclude('remote.origin.url=https://example.test/widgets.git\n');
  expect(config).not.toInclude(copy);
});

test('it checks out the pinned commit when a branch carries the name of its commit ID', async () => {
  const ctx = await setupTest();

  writeFileSync(join(ctx.work, 'README.md'), 'moved\n');

  await $`git commit -q -am moved`.env(ctx.env).cwd(ctx.work).quiet();
  await $`git branch ${ctx.sha}`.env(ctx.env).cwd(ctx.work).quiet();
  await $`git push -q origin ${ctx.sha} main`.env(ctx.env).cwd(ctx.work).quiet();
  await $`git symbolic-ref HEAD refs/heads/${ctx.sha}`.env(ctx.env).cwd(ctx.upstream).quiet();

  const clone = await createGuestClone(ctx.provider, {
    host: 'h',
    directory: ctx.directory,
    url: ctx.upstream,
    originURL: ctx.upstream,
    sha: ctx.sha,
    branch: null,
    transports: ['file'],
  });

  const head = await $`git rev-parse HEAD`.env(ctx.env).cwd(ctx.directory).text();

  expect(clone).toStrictEqual({ ok: true });
  expect(head.trim()).toBe(ctx.sha);
});
