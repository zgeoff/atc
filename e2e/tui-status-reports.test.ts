import { expect, test } from 'bun:test';
import { spawnClaudeSession } from '@atc/app/test-utils/spawn-claude-session';
import { startTUIHarness } from '@atc/app/test-utils/start-tui-harness';
import { KEYS } from '@atc/core/test-utils/keys';
import { createMigratedStateDB } from '@atc/store/test-utils/create-migrated-state-db';

function setupTest(answerStatusQuery: boolean) {
  const harness = startTUIHarness({ createStateDB: createMigratedStateDB, answerStatusQuery });

  return {
    ...harness,
    esc: '\u001B',
    toBase64: (text: string) => Buffer.from(text, 'utf8').toString('base64'),
  };
}

test('it asks the terminal for status support before the device attributes query', async () => {
  const ctx = setupTest(false);

  ctx.boot();

  await ctx.waitFor('n  new');

  expect(ctx.read()).toInclude(`${ctx.esc}]7501;?${ctx.esc}\\${ctx.esc}[c`);
});

test('it reports an idle fleet to a terminal that answered the query', async () => {
  const ctx = setupTest(true);

  ctx.boot();

  await ctx.waitFor(
    `${ctx.esc}]7501;state=idle:app=atc:msg=${ctx.toBase64('0 sessions idle')}${ctx.esc}\\`,
  );
});

test("it reports each session's record and the fleet's most urgent state", async () => {
  const ctx = setupTest(true);

  ctx.boot();

  await ctx.waitFor('n  new');

  await spawnClaudeSession(ctx, 'needytest');

  await ctx.waitFor(
    `${ctx.esc}]7501;state=blocked:app=atc:msg=${ctx.toBase64('1 session needs you')}`,
  );

  await ctx.waitFor(`:title=${ctx.toBase64('needytest')}`);

  expect(ctx.read()).toMatch(/\]7501;state=blocked:app=atc:id=[0-9a-f]{10}:/u);
});

test('it clears its records when it exits', async () => {
  const ctx = setupTest(true);

  ctx.boot();

  await ctx.waitFor(`${ctx.esc}]7501;state=idle:app=atc`);

  ctx.write(KEYS.ctrlSpace);

  await ctx.waitFor('no sessions');

  ctx.reset();
  ctx.write('q');

  await ctx.waitForExit();

  expect(ctx.read()).toInclude(`${ctx.esc}]7501;state=clear${ctx.esc}\\`);
});

test('it sends no report to a terminal that did not answer the query', async () => {
  const ctx = setupTest(false);

  ctx.boot();

  await ctx.waitFor('n  new');

  await spawnClaudeSession(ctx, 'quiettest');

  expect(ctx.read()).not.toInclude(`${ctx.esc}]7501;state=`);
});
