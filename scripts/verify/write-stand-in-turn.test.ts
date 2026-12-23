import { expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createTempDir } from '@zgeoff/testing/fs';
import { writeStandInTurn } from './write-stand-in-turn.ts';

function setupTest() {
  const home = createTempDir('atc-verify-stand-in-turn-').path;

  return { home, turn: join(home, 'fake-claude-turn') };
}

test('it gives the headless stand-in the turn kind to play', () => {
  const ctx = setupTest();

  writeStandInTurn(ctx.home, 'background');

  expect(readFileSync(ctx.turn, 'utf8')).toBe('background\n');
});

test('it removes the turn file for a result, so the stand-in ends its turn with one again', () => {
  const ctx = setupTest();

  writeStandInTurn(ctx.home, 'error');
  writeStandInTurn(ctx.home, 'result');

  expect(existsSync(ctx.turn)).toBe(false);
});
