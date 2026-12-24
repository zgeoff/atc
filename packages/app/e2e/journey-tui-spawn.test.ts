import { expect, test } from 'bun:test';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createGitFixture } from '@atc/core/test-utils/create-git-fixture';
import { KEYS } from '@atc/core/test-utils/keys';
import { buildHookSettingsPath } from '@atc/harness-claude';
import { createDaemonClient } from '@atc/protocol/client';
import { createMigratedStateDB } from '@atc/store/test-utils/create-migrated-state-db';
import { openTestStateStore } from '@atc/store/test-utils/open-test-state-store';
import { registerTestCleanup, waitFor } from '@zgeoff/testing';
import { $ } from 'bun';
import { openAgentStep } from '../src/test-utils/open-agent-step';
import { spawnClaudeSession } from '../src/test-utils/spawn-claude-session';
import { startTUIHarness } from '../src/test-utils/start-tui-harness';

function setupTest() {
  return startTUIHarness({ createStateDB: createMigratedStateDB });
}

test('it leaves an agent with no installed binary out of the picker', async () => {
  const ctx = setupTest();

  ctx.boot();

  await ctx.waitFor('n  new');

  ctx.reset();
  ctx.write('n');

  // The agent step opens before the daemon lists the agents, so the menu is
  // read once an agent it lists is drawn.
  await ctx.waitFor('Grok');

  const menu = ctx.read();

  expect(menu).toInclude('Claude');
  expect(menu).toInclude('Grok');
  expect(menu).not.toInclude('Codex');
}, 15_000);

test('it spawns the agent that typing filters the agent step to', async () => {
  const ctx = setupTest();

  ctx.boot();

  await ctx.waitFor('n  new');

  await openAgentStep(ctx);

  ctx.write('grok');

  await ctx.waitFor('> grok');
  await ctx.waitForGone('Claude');

  ctx.write(KEYS.enter);

  await ctx.waitFor('spawn: workspace');

  ctx.write(KEYS.enter);

  await ctx.waitFor('spawn: name');

  ctx.write(`filtered${KEYS.enter}`);

  await ctx.waitFor('spawn: initial prompt');

  ctx.reset();
  ctx.write(KEYS.enter);

  await ctx.waitFor('FAKE_GROK_UP');

  const store = await openTestStateStore(ctx.paths.dbFile);

  registerTestCleanup(() => store.stop());

  await waitFor(async () => {
    const fleet = await store.loadFleet();

    expect(fleet).toStrictEqual([expect.objectContaining({ name: 'filtered', agent: 'grok' })]);
  });
});

test('it shows a refused spawn in the picker and keeps the entered prompt', async () => {
  const ctx = setupTest();

  ctx.writeConfig({
    agents: {
      claude: { pluginDirs: [join(ctx.home, 'missing-plugins')] },
      grok: { bin: join(ctx.home, 'missing-grok') },
    },
  });

  ctx.boot();

  await ctx.waitFor('n  new');

  // One installed agent is no choice, so the flow passes the agent step on its own once the daemon answers; a key typed there would land on the directory step instead.
  ctx.write('n');

  await ctx.waitFor('spawn: workspace');

  ctx.write(KEYS.enter);

  await ctx.waitFor('spawn: name');

  ctx.reset();
  ctx.write(`broken${KEYS.enter}`);

  await ctx.waitFor('spawn: initial prompt');

  ctx.write('hello');

  await ctx.waitFor('> hello');

  ctx.reset();
  ctx.write(KEYS.enter);

  await ctx.waitFor('bad_args: plugin folder');

  const screen = ctx.read();

  expect(screen).toInclude('spawn: initial prompt');
  expect(screen).toInclude('> hello');
  expect(screen).not.toInclude('FAKE_CLAUDE_UP');
}, 15_000);

test('it spawns on the target chosen in the target step, keeping the choice across esc', async () => {
  const ctx = setupTest();

  ctx.writeConfig({
    targets: {
      local: { provider: 'local-pty' },
      alt: { provider: 'local-pty', tag: 'alt' },
      far: { provider: 'nowhere' },
    },
    defaultTarget: 'local',
  });

  ctx.boot();

  await ctx.waitFor('n  new');

  await openAgentStep(ctx);

  ctx.write(KEYS.enter);

  await ctx.waitFor('spawn: workspace');

  ctx.reset();
  ctx.write(KEYS.enter);

  await ctx.waitFor('spawn: target');

  const menu = ctx.read();

  expect(menu).toInclude('\u001B[7mlocal  local-pty · default');
  expect(menu).toInclude('\u001B[90mfar  nowhere · unavailable');

  ctx.reset();
  ctx.write('alt');

  await ctx.waitForGone('far  nowhere');
  await ctx.waitFor('\u001B[7malt  local-pty');

  ctx.write(KEYS.enter);

  await ctx.waitFor('spawn: name');

  ctx.reset();
  ctx.write(KEYS.esc);

  await ctx.waitFor('\u001B[7malt  local-pty');

  ctx.reset();
  ctx.write(KEYS.enter);

  await ctx.waitFor('spawn: name');

  ctx.write(`elsewhere${KEYS.enter}`);

  await ctx.waitFor('spawn: initial prompt');

  ctx.reset();
  ctx.write(KEYS.enter);

  await ctx.waitFor('FAKE_CLAUDE_UP');

  const daemon = createDaemonClient(ctx.paths.daemonSocketPath);

  registerTestCleanup(() => {
    daemon.stop();
  });

  await daemon.sendHello('atc/test');

  const listed = await daemon.sendRequest('session.list');

  expect(listed['sessions']).toMatchObject([
    { name: 'elsewhere', cwd: ctx.home, locator: { targetID: 'alt' } },
  ]);
});

test('it keeps the target step open on a target whose provider the daemon lacks', async () => {
  const ctx = setupTest();

  ctx.writeConfig({
    targets: {
      local: { provider: 'local-pty' },
      alt: { provider: 'local-pty', tag: 'alt' },
      far: { provider: 'nowhere' },
    },
    defaultTarget: 'local',
  });

  ctx.boot();

  await ctx.waitFor('n  new');

  await openAgentStep(ctx);

  ctx.write(KEYS.enter);

  await ctx.waitFor('spawn: workspace');

  ctx.write(KEYS.enter);

  await ctx.waitFor('spawn: target');

  ctx.reset();
  ctx.write(KEYS.down);

  await ctx.waitFor('\u001B[7malt  local-pty');

  ctx.reset();
  ctx.write(KEYS.down);

  await ctx.waitFor('\u001B[7mfar  nowhere');

  ctx.reset();
  ctx.write(KEYS.enter);

  await ctx.waitFor("target 'far' is unavailable on this daemon");

  expect(ctx.read()).not.toInclude('spawn: name');

  ctx.reset();
  ctx.write(KEYS.esc);

  await ctx.waitFor('spawn: workspace');
}, 15_000);

test('it sends a dirty local directory to a target off the daemon machine as a path workspace past its uncommitted file', async () => {
  const ctx = setupTest();

  const fixture = await createGitFixture();

  writeFileSync(join(fixture.work, 'scratch.txt'), 'uncommitted\n');

  await $`git remote remove origin`.env(fixture.env).cwd(fixture.work).quiet();

  ctx.writeConfig({
    targets: {
      local: { provider: 'local-pty' },
      box: { provider: 'imp', url: 'http://127.0.0.1:9' },
    },
    defaultTarget: 'local',
  });

  ctx.boot();

  await ctx.waitFor('n  new');

  await openAgentStep(ctx);

  ctx.write(KEYS.enter);

  await ctx.waitFor('spawn: workspace');

  ctx.write(fixture.work);

  await ctx.waitFor(ctx.formatInput(fixture.work));

  ctx.write(KEYS.enter);

  await ctx.waitFor('spawn: target');

  ctx.reset();
  ctx.write(KEYS.down);

  await ctx.waitFor('\u001B[7mbox  imp');

  ctx.write(KEYS.enter);

  await ctx.waitFor('spawn: name');

  ctx.write(KEYS.enter);

  await ctx.waitFor('spawn: initial prompt');

  ctx.reset();
  ctx.write(KEYS.enter);

  // Without the path workspace the spawn would reach impd.
  await ctx.waitFor('no_origin', 10_000);

  expect(ctx.read()).not.toInclude('workspace_dirty');
  expect(ctx.read()).not.toInclude('FAKE_CLAUDE_UP');
});

test('it starts claude with the settings file atc generates', async () => {
  const ctx = setupTest();

  ctx.boot();

  await ctx.waitFor('n  new');

  await spawnClaudeSession(ctx, 'withsettings');

  const settings = `--settings ${buildHookSettingsPath(ctx.paths.stateDir, 'claude')} `;

  // The stub prints its arguments on its ready line, which the screen wraps, and the rest of that
  // line can reach the screen after the ready word does.
  const screen = await waitFor(() => {
    const text = ctx.read().replaceAll('\n', '');

    if (!text.includes(settings)) {
      throw new Error('the stub has not drawn its arguments yet');
    }

    return text;
  });

  expect(screen).toInclude(settings);
});
