import { expect, onTestFinished, test } from 'bun:test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { updateEnv } from '@zgeoff/testing';
import { createTempDir } from '@zgeoff/testing/fs';
import { pickGitIdentity, readHostGitIdentity } from './read-host-git-identity';

function setupTest() {
  const temporaryDirectory = createTempDir('atc-host-identity-');
  const config = join(temporaryDirectory.path, 'gitconfig');

  updateEnv('GIT_CONFIG_GLOBAL', config);
  updateEnv('GIT_CONFIG_NOSYSTEM', '1');

  return { config };
}

test('it reads the name and email from the global git config', async () => {
  const ctx = setupTest();

  writeFileSync(ctx.config, '[user]\n\tname = Ada Lovelace\n\temail = ada@example.com\n');

  const identity = await readHostGitIdentity();

  expect(identity).toStrictEqual({
    name: 'Ada Lovelace',
    email: 'ada@example.com',
  });
});

test('it resolves to null when the global git config holds no email', async () => {
  const ctx = setupTest();

  writeFileSync(ctx.config, '[user]\n\tname = Ada Lovelace\n');

  const identity = await readHostGitIdentity();

  expect(identity).toBeNull();
});

test('it resolves to null when the global git config holds no name', async () => {
  const ctx = setupTest();

  writeFileSync(ctx.config, '[user]\n\temail = ada@example.com\n');

  const identity = await readHostGitIdentity();

  expect(identity).toBeNull();
});

test('it ignores the identity of the repository the daemon runs in', async () => {
  const ctx = setupTest();

  writeFileSync(ctx.config, '[user]\n\tname = Ada Lovelace\n\temail = ada@example.com\n');

  const repo = createTempDir('atc-host-identity-repo-');
  const gitDir = join(repo.path, '.git');

  mkdirSync(join(gitDir, 'objects'), { recursive: true });
  mkdirSync(join(gitDir, 'refs'));
  writeFileSync(join(gitDir, 'HEAD'), 'ref: refs/heads/main\n');

  writeFileSync(
    join(gitDir, 'config'),
    '[user]\n\tname = Local Person\n\temail = local@example.com\n',
  );

  const previous = process.cwd();

  process.chdir(repo.path);

  onTestFinished(() => {
    process.chdir(previous);
  });

  const identity = await readHostGitIdentity();

  expect(identity).toStrictEqual({
    name: 'Ada Lovelace',
    email: 'ada@example.com',
  });
});

test('it ignores the identity of the repository the environment points git at', async () => {
  const ctx = setupTest();

  writeFileSync(ctx.config, '[user]\n\tname = Ada Lovelace\n\temail = ada@example.com\n');

  const repo = createTempDir('atc-host-identity-env-repo-');
  const gitDir = join(repo.path, '.git');

  mkdirSync(join(gitDir, 'objects'), { recursive: true });
  mkdirSync(join(gitDir, 'refs'));
  writeFileSync(join(gitDir, 'HEAD'), 'ref: refs/heads/main\n');

  writeFileSync(
    join(gitDir, 'config'),
    '[user]\n\tname = Local Person\n\temail = local@example.com\n',
  );

  updateEnv('GIT_DIR', gitDir);

  const identity = await readHostGitIdentity();

  expect(identity).toStrictEqual({
    name: 'Ada Lovelace',
    email: 'ada@example.com',
  });
});

test('it takes the last value of a name the global git config sets twice', async () => {
  const ctx = setupTest();

  writeFileSync(
    ctx.config,
    '[user]\n\tname = Old Name\n\temail = ada@example.com\n[user]\n\tname = Ada Lovelace\n',
  );

  const identity = await readHostGitIdentity();

  expect(identity).toStrictEqual({ name: 'Ada Lovelace', email: 'ada@example.com' });
});

test('it resolves to null when a later bare name line clears the name', async () => {
  const ctx = setupTest();

  writeFileSync(ctx.config, '[user]\n\tname = Ada Lovelace\n\temail = ada@example.com\n\tname\n');

  const identity = await readHostGitIdentity();

  expect(identity).toBeNull();
});

test.each([
  ['an empty listing', ''],
  ['a listing with only a name', 'user.name\nAda\0'],
  ['a listing with an empty email', 'user.name\nAda\0user.email\n\0'],
])('#pickGitIdentity finds no identity in %s', (_label, listed) => {
  expect(pickGitIdentity(listed)).toBeNull();
});
