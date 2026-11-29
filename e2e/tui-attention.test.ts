import { expect, test } from 'bun:test';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnClaudeSession } from '@atc/app/test-utils/spawn-claude-session';
import { startTUIHarness } from '@atc/app/test-utils/start-tui-harness';
import { KEYS } from '@atc/core/test-utils/keys';
import { createMigratedStateDB } from '@atc/store/test-utils/create-migrated-state-db';
import { waitFor } from '@zgeoff/testing';

function setupTest() {
  return startTUIHarness({ createStateDB: createMigratedStateDB });
}

test('it keeps a blocked session blocked when attaching it', async () => {
  const ctx = setupTest();

  ctx.boot();

  await ctx.waitFor('n  new');

  await spawnClaudeSession(ctx, 'needytest');

  ctx.reset();
  ctx.write(KEYS.ctrlSpace);

  await ctx.waitFor('◆ 1 need you');
  await ctx.waitFor('╭─ ');

  ctx.write(KEYS.enter);

  await ctx.waitForGone('╭─ ');

  expect(readFileSync(ctx.paths.statusFile, 'utf8')).toInclude('"blocked":1');
});

test('it moves a finished session to idle when attaching it', async () => {
  const ctx = setupTest();

  // The turn starts, and ends only after the owner has left the session, so it finishes unseen.
  writeFileSync(
    join(ctx.home, 'fake-claude-events.jsonl'),
    `${JSON.stringify({ hook_event_name: 'UserPromptSubmit', session_id: 'fake-1' })}\n${JSON.stringify({ hook_event_name: 'Stop', session_id: 'fake-1' })}\n`,
  );

  ctx.boot();

  await ctx.waitFor('n  new');

  await spawnClaudeSession(ctx, 'finishedtest');

  // The overlay's i key goes home, which detaches the session.
  ctx.reset();
  ctx.write(KEYS.ctrlSpace);

  await ctx.waitFor('╭─ ');

  ctx.write('i');

  await waitFor(() => {
    expect(readFileSync(ctx.paths.statusFile, 'utf8')).toInclude('"done":1');
  });

  ctx.reset();
  ctx.write(KEYS.ctrlSpace);

  await ctx.waitFor('╭─ ');

  ctx.write(KEYS.enter);

  await waitFor(
    () => {
      expect(readFileSync(ctx.paths.statusFile, 'utf8')).toInclude('"idle":1');
    },
    { timeoutMs: 3000 },
  );
});

test('it attaches the session that needs you on tab', async () => {
  const ctx = setupTest();

  ctx.boot();

  await ctx.waitFor('n  new');

  await spawnClaudeSession(ctx, 'needy');

  ctx.reset();
  ctx.write(KEYS.ctrlSpace);

  // The daemon writes status.json before the client hears of the change, and a Tab the client
  // reads first finds nothing to jump to.
  await ctx.waitFor('╭─ ');
  await ctx.waitFor('◆ 1 need you');

  ctx.reset();
  ctx.write(KEYS.tab);

  // The attach jiggle repaints the fake, whose marker only reaches the screen while attached.
  await ctx.waitFor('FAKE_CLAUDE_UP');
}, 15_000);

test('it tab-jumps to a finished session when none need you', async () => {
  const ctx = setupTest();

  // The turn starts, and ends only after the owner has left the session, so it finishes unseen.
  writeFileSync(
    join(ctx.home, 'fake-claude-events.jsonl'),
    `${JSON.stringify({ hook_event_name: 'UserPromptSubmit', session_id: 'fake-1' })}\n${JSON.stringify({ hook_event_name: 'Stop', session_id: 'fake-1' })}\n`,
  );

  ctx.boot();

  await ctx.waitFor('n  new');

  await spawnClaudeSession(ctx, 'finished');

  // The overlay's i key goes home, which detaches the session.
  ctx.reset();
  ctx.write(KEYS.ctrlSpace);

  await ctx.waitFor('╭─ ');

  ctx.write('i');

  await waitFor(() => {
    expect(readFileSync(ctx.paths.statusFile, 'utf8')).toInclude('"done":1');
  });

  ctx.reset();
  ctx.write(KEYS.ctrlSpace);

  // The daemon writes status.json before the client hears of the change, and a Tab the client
  // reads first finds nothing to jump to.
  await ctx.waitFor('╭─ ');
  await ctx.waitFor('✓');

  ctx.reset();
  ctx.write(KEYS.tab);

  // The fake's marker only reaches the screen while attached; the attach jiggle repaints it.
  await ctx.waitFor('FAKE_CLAUDE_UP');
}, 15_000);
