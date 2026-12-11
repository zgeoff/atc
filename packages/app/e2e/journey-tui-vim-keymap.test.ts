import { expect, test } from 'bun:test';
import { KEYS } from '@atc/core/test-utils/keys';
import { createMigratedStateDB } from '@atc/store/test-utils/create-migrated-state-db';
import { startTUIHarness } from '../src/test-utils/start-tui-harness';

function setupTest() {
  const tui = startTUIHarness({ createStateDB: createMigratedStateDB });

  tui.writeConfig({ keymap: 'vim', agents: { grok: { bin: `${tui.home}/missing-grok` } } });

  return tui;
}

test('it edits the name in normal mode and goes back on the second esc', async () => {
  const ctx = setupTest();

  ctx.boot();

  await ctx.waitFor('n  new');

  ctx.write('n');

  await ctx.waitFor('spawn: workspace');

  ctx.write(KEYS.enter);

  await ctx.waitFor('spawn: name');

  ctx.write('wv foo bar');

  await ctx.waitFor('> wv foo bar');

  ctx.reset();
  ctx.write(KEYS.esc);

  await ctx.waitFor('NORMAL · session name');

  ctx.reset();
  ctx.write('0dw');

  await ctx.waitFor('> foo bar');

  ctx.reset();
  ctx.write('u');

  await ctx.waitFor('> wv foo bar');

  ctx.reset();
  ctx.write(KEYS.esc);

  await ctx.waitFor('spawn: workspace');

  expect(ctx.read()).not.toInclude('NORMAL');
}, 15_000);

test('it types j and k into the name in insert mode', async () => {
  const ctx = setupTest();

  ctx.boot();

  await ctx.waitFor('n  new');

  ctx.write('n');

  await ctx.waitFor('spawn: workspace');

  ctx.write(KEYS.enter);

  await ctx.waitFor('spawn: name');

  ctx.write('jk');

  await ctx.waitFor('> jk');
}, 15_000);
