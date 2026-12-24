import { expect, test } from 'bun:test';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createGitFixture } from '@atc/core/test-utils/create-git-fixture';
import { KEYS } from '@atc/core/test-utils/keys';
import { createDaemonClient } from '@atc/protocol/client';
import { buildStubSignedInGH } from '@atc/source-github/test-utils/build-stub-signed-in-gh';
import { buildStubSignedOutGH } from '@atc/source-github/test-utils/build-stub-signed-out-gh';
import { createMigratedStateDB } from '@atc/store/test-utils/create-migrated-state-db';
import { registerTestCleanup } from '@zgeoff/testing';
import { createStubBin } from '@zgeoff/testing/bin';
import { $ } from 'bun';
import { openAgentStep } from '../src/test-utils/open-agent-step';
import { startTUIHarness } from '../src/test-utils/start-tui-harness';

function setupTest() {
  return startTUIHarness({ createStateDB: createMigratedStateDB });
}

test('it keeps paths and slash filters in the one list', async () => {
  const ctx = setupTest();

  createStubBin(join(ctx.home, 'bin'), 'gh', { script: buildStubSignedOutGH() });

  ctx.boot();

  await ctx.waitFor('n  new');

  await openAgentStep(ctx);

  ctx.write(KEYS.enter);

  await ctx.waitFor('spawn: workspace');

  ctx.reset();
  ctx.write('~/');

  await ctx.waitFor('> ~/');

  ctx.reset();
  ctx.write(KEYS.ctrlU);

  await ctx.waitFor('> █');

  ctx.reset();
  ctx.write('atc/src');

  await ctx.waitFor('> atc/src');

  expect(ctx.read()).toInclude('spawn: workspace');
});

test('it leaves shift+tab unbound in the workspace list', async () => {
  const ctx = setupTest();

  createStubBin(join(ctx.home, 'bin'), 'gh', { script: buildStubSignedOutGH() });

  ctx.boot();

  await ctx.waitFor('n  new');

  await openAgentStep(ctx);

  ctx.reset();
  ctx.write(KEYS.enter);

  await ctx.waitFor('spawn: workspace');

  // An answer that comes after Down can take the row Down lands on, and the highlight with it.
  await ctx.waitFor('gh is not signed in');
  await ctx.waitForGone('listing…');

  expect(ctx.read()).toInclude('\u001B[7m~');

  ctx.reset();
  ctx.write(KEYS.down);

  await ctx.waitFor('\u001B[7m');

  expect(ctx.read()).not.toInclude('\u001B[7m~');

  // Shift+Tab sends no letter into the field and moves no row: Up lands on the first row again.
  ctx.reset();
  ctx.write(KEYS.shiftTab);
  ctx.write(KEYS.up);

  await ctx.waitFor('\u001B[7m~');

  expect(ctx.read()).not.toInclude('[Z');
});

test('it keeps a pasted git URL in the one list as typed text', async () => {
  const ctx = setupTest();

  createStubBin(join(ctx.home, 'bin'), 'gh', { script: buildStubSignedOutGH() });

  ctx.boot();

  await ctx.waitFor('n  new');

  await openAgentStep(ctx);

  ctx.write(KEYS.enter);

  await ctx.waitFor('spawn: workspace');

  ctx.reset();
  ctx.write('https://github.com/acme/app.git');

  await ctx.waitFor('> https://github.com/acme/app.git');

  expect(ctx.read()).toInclude('spawn: workspace');
});

test('it drives a source from its candidates to the confirm screen', async () => {
  const ctx = setupTest();

  const fixture = await createGitFixture();

  createStubBin(join(ctx.home, 'bin'), 'gh', { script: buildStubSignedInGH() });
  mkdirSync(join(ctx.home, 'mirror', 'acme'), { recursive: true });

  await $`git clone --quiet --bare --template= ${fixture.upstream} ${join(ctx.home, 'mirror', 'acme', 'app.git')}`
    .env(fixture.env)
    .quiet();

  // The daemon reads the home's git config, which sends the https form of
  // acme/app to the mirror, so no request reaches GitHub.
  writeFileSync(
    join(ctx.home, '.gitconfig'),
    `[url "file://${join(ctx.home, 'mirror')}/"]\n\tinsteadOf = https://github.com/\n`,
  );

  ctx.boot();

  await ctx.waitFor('n  new');

  await openAgentStep(ctx);

  ctx.write(KEYS.enter);

  await ctx.waitFor('spawn: workspace');

  ctx.reset();
  ctx.write('github');

  await ctx.waitFor('\u001B[7mgithub:me/dots  dotfiles');

  ctx.reset();
  ctx.write(`${KEYS.ctrlU}acme/${KEYS.enter}`);

  await ctx.waitFor('\u001B[7mgithub:acme/app  private');

  ctx.reset();
  ctx.write(KEYS.enter);

  await ctx.waitFor(`main  default · ${fixture.sha.slice(0, 7)}`);

  ctx.reset();
  ctx.write(KEYS.enter);

  await ctx.waitFor('spawn: confirm');

  expect(ctx.read()).toInclude('source  https://github.com/acme/app.git');
});

test('it spawns the repository a source reads typed text as, through to its workspace', async () => {
  const ctx = setupTest();

  const fixture = await createGitFixture();

  createStubBin(join(ctx.home, 'bin'), 'gh', { script: buildStubSignedOutGH() });

  ctx.boot();

  await ctx.waitFor('n  new');

  await openAgentStep(ctx);

  ctx.write(KEYS.enter);

  await ctx.waitFor('spawn: workspace');

  ctx.reset();
  ctx.write(`file://${fixture.upstream}${KEYS.enter}`);

  await ctx.waitFor(`main  default · ${fixture.sha.slice(0, 7)}`, 10_000);

  ctx.write(KEYS.enter);

  await ctx.waitFor('spawn: confirm');

  ctx.write(KEYS.enter);

  await ctx.waitFor('spawn: name');

  ctx.write(`picked${KEYS.enter}`);

  await ctx.waitFor('spawn: initial prompt');

  ctx.write(KEYS.enter);

  await ctx.waitFor('FAKE_CLAUDE_UP', 10_000);

  const daemon = createDaemonClient(ctx.paths.daemonSocketPath);

  registerTestCleanup(() => {
    daemon.stop();
  });

  await daemon.sendHello('atc/test');

  const listed = await daemon.sendRequest('session.list');

  expect(listed['sessions']).toMatchObject([
    {
      name: 'picked',
      cwd: join(
        ctx.home,
        '.local',
        'share',
        'atc',
        'workspaces',
        `upstream-main-${fixture.sha.slice(0, 7)}`,
      ),
      workspace: { repoURL: `file://${fixture.upstream}`, sha: fixture.sha, ref: 'main' },
    },
  ]);
});

test('it lists the scope a source reads from typed text once, with no target step before it', async () => {
  const ctx = setupTest();

  createStubBin(join(ctx.home, 'bin'), 'gh', { script: buildStubSignedInGH() });

  ctx.writeConfig({
    targets: { local: { provider: 'local-pty' }, alt: { provider: 'local-pty', tag: 'alt' } },
    defaultTarget: 'local',
  });

  ctx.boot();

  await ctx.waitFor('n  new');

  await openAgentStep(ctx);

  ctx.write(KEYS.enter);

  await ctx.waitFor('spawn: workspace');

  ctx.reset();
  ctx.write('acme/');

  await ctx.waitFor('> acme/');

  ctx.write(KEYS.enter);

  await ctx.waitFor('github:acme/app  private');

  expect(ctx.read()).toInclude('spawn: workspace · github: acme');
  expect(ctx.read()).not.toInclude('spawn: target');

  const lists = readFileSync(join(ctx.home, 'gh-argv'), 'utf8')
    .split('\n')
    .filter((line) => line.startsWith('repo list acme '));

  expect(lists).toHaveLength(1);
});

test('it refuses a spawn when the config offers no sources', async () => {
  const ctx = setupTest();

  createStubBin(join(ctx.home, 'bin'), 'gh', { script: buildStubSignedOutGH() });

  ctx.writeConfig({ workspaces: { sources: [] } });
  ctx.boot();

  await ctx.waitFor('n  new');

  await openAgentStep(ctx);

  ctx.reset();
  ctx.write(KEYS.enter);

  await ctx.waitFor('the daemon offers no sources');

  expect(ctx.read()).not.toInclude('spawn: workspace');
});

test('it lists an owner typed in the list through the source that reads it', async () => {
  const ctx = setupTest();

  createStubBin(join(ctx.home, 'bin'), 'gh', { script: buildStubSignedInGH() });

  ctx.boot();

  await ctx.waitFor('n  new');

  await openAgentStep(ctx);

  ctx.write(KEYS.enter);

  await ctx.waitFor('spawn: workspace');

  ctx.reset();
  ctx.write(`acme/${KEYS.enter}`);

  await ctx.waitFor('spawn: workspace · github: acme');
  await ctx.waitFor('github:acme/app  private');

  const lists = readFileSync(join(ctx.home, 'gh-argv'), 'utf8')
    .split('\n')
    .filter((line) => line.startsWith('repo list acme '));

  expect(lists).toHaveLength(1);
});

test('it probes a repository typed in the list at the URL its source reads it as', async () => {
  const ctx = setupTest();

  const fixture = await createGitFixture();

  createStubBin(join(ctx.home, 'bin'), 'gh', { script: buildStubSignedOutGH() });
  mkdirSync(join(ctx.home, 'mirror', 'acme'), { recursive: true });

  await $`git clone --quiet --bare --template= ${fixture.upstream} ${join(ctx.home, 'mirror', 'acme', 'app.git')}`
    .env(fixture.env)
    .quiet();

  // The daemon reads the home's git config, so no request reaches GitHub.
  writeFileSync(
    join(ctx.home, '.gitconfig'),
    `[url "file://${join(ctx.home, 'mirror')}/"]\n\tinsteadOf = https://github.com/\n`,
  );

  ctx.boot();

  await ctx.waitFor('n  new');

  await openAgentStep(ctx);

  ctx.write(KEYS.enter);

  await ctx.waitFor('spawn: workspace');

  ctx.reset();
  ctx.write(`acme/app${KEYS.enter}`);

  await ctx.waitFor(`main  default · ${fixture.sha.slice(0, 7)}`);

  ctx.reset();
  ctx.write(KEYS.enter);

  await ctx.waitFor('spawn: confirm');

  expect(ctx.read()).toInclude('source  https://github.com/acme/app.git');
});

test('it offers only the sources the config gives, and returns esc from the ref step to the list', async () => {
  const ctx = setupTest();

  const fixture = await createGitFixture();

  createStubBin(join(ctx.home, 'bin'), 'gh', { script: buildStubSignedOutGH() });

  ctx.writeConfig({ workspaces: { sources: ['git', 'dirs'] } });
  ctx.boot();

  await ctx.waitFor('n  new');

  await openAgentStep(ctx);

  ctx.reset();
  ctx.write(KEYS.enter);

  await ctx.waitFor('spawn: workspace');

  ctx.reset();
  ctx.write(`file://${fixture.upstream}${KEYS.enter}`);

  await ctx.waitFor(`main  default · ${fixture.sha.slice(0, 7)}`);

  ctx.reset();
  ctx.write(KEYS.esc);

  await ctx.waitFor(ctx.formatInput(`file://${fixture.upstream}`));

  expect(ctx.read()).toInclude('spawn: workspace');
  expect(ctx.read()).not.toInclude('github');
});
