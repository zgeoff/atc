import { expect, test } from 'bun:test';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readClaudeTurnLines } from '@atc/harness-claude/test-utils/read-claude-turn-lines';
import { createTempDir } from '@zgeoff/testing/fs';
import { runHeadlessStandIn } from './run-headless-stand-in.ts';
import { writeStandInTurn } from './write-stand-in-turn.ts';

function setupTest() {
  const home = createTempDir('atc-verify-headless-stand-in-').path;
  const cliEntry = join(home, 'cli.ts');

  writeFileSync(cliEntry, '');

  const runTurn = async (args: readonly string[], prompt: string) => {
    const written: string[] = [];

    await runHeadlessStandIn({
      cliEntry,
      args,
      env: { HOME: home, ATC_SESSION_ID: 's-1' },
      prompt,
      write: (text) => {
        written.push(text);
      },
      sleep: () => Promise.resolve(),
    });

    return written
      .join('')
      .split('\n')
      .filter((line) => line !== '');
  };

  return { home, runTurn };
}

test('it counts the usage of a resumed turn on from the turn before it', async () => {
  const ctx = setupTest();

  await ctx.runTurn(['-p', '--output-format', 'stream-json'], 'one');

  const lines = await ctx.runTurn(['-p', '--resume', 'fake-s-1'], 'two');

  expect(readClaudeTurnLines(lines).at(-1)).toStrictEqual({
    kind: 'end',
    end: expect.objectContaining({ kind: 'result', result: 'GOT:two' }),
    totals: expect.objectContaining({ inputTokens: 200, outputTokens: 20 }),
  });
});

test('it writes both results of a background turn, the second after the first', async () => {
  const ctx = setupTest();

  writeStandInTurn(ctx.home, 'background');

  const lines = await ctx.runTurn(['-p'], 'check the hangar');

  expect(readClaudeTurnLines(lines).filter((reading) => reading.kind === 'end')).toStrictEqual([
    {
      kind: 'end',
      end: expect.objectContaining({ kind: 'result', result: 'GOT:check the hangar' }),
      totals: expect.objectContaining({ inputTokens: 100, outputTokens: 10 }),
    },
    {
      kind: 'end',
      end: expect.objectContaining({ kind: 'result', result: 'WOKE:check the hangar' }),
      totals: expect.objectContaining({ inputTokens: 200, outputTokens: 20 }),
    },
  ]);
});
