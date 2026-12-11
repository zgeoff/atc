import { expect, test } from 'bun:test';
import { createGitFixture } from '@atc/core/test-utils/create-git-fixture';
import { $ } from 'bun';
import { readSourceRepoName } from './read-source-repo-name';

async function setupTest() {
  const fixture = await createGitFixture({ prefix: 'atc-source-repo-' });

  return { env: fixture.env, work: fixture.work };
}

test('it names the GitHub repo a git source clones', async () => {
  const name = await readSourceRepoName({
    kind: 'git',
    url: 'https://github.com/acme/widgets.git',
    ref: 'main',
  });

  expect(name).toBe('widgets');
});

test("it names the GitHub repo a path source's origin names", async () => {
  const ctx = await setupTest();

  await $`git remote set-url origin git@github.com:acme/gadgets.git`.env(ctx.env).cwd(ctx.work);

  const name = await readSourceRepoName({ kind: 'path', path: ctx.work });

  expect(name).toBe('gadgets');
});

test('it names no repo for a path source whose origin is not on GitHub', async () => {
  const ctx = await setupTest();
  const name = await readSourceRepoName({ kind: 'path', path: ctx.work });

  expect(name).toBeNull();
});

test('it names no repo for a path source that is missing', async () => {
  const name = await readSourceRepoName({ kind: 'path', path: '/nonexistent/atc-source-repo' });

  expect(name).toBeNull();
});
