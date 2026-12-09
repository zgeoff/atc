import { expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createTempDir } from '@zgeoff/testing/fs';
import { writeStandInStart } from './write-stand-in-start.ts';

function setupTest() {
  const home = createTempDir('atc-verify-stand-in-').path;

  return { home, events: join(home, 'fake-claude-events.jsonl') };
}

test('it gives the stand-in a Stop event to report in place of its permission prompt', () => {
  const ctx = setupTest();

  writeStandInStart(ctx.home, 'turn-done');

  expect(readFileSync(ctx.events, 'utf8')).toBe('{"hook_event_name":"Stop"}\n');
});

test('it removes the events file, so the stand-in asks for its permission again', () => {
  const ctx = setupTest();

  writeStandInStart(ctx.home, 'turn-done');
  writeStandInStart(ctx.home, 'permission');

  expect(existsSync(ctx.events)).toBe(false);
});
