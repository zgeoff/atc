import { expect, test } from 'bun:test';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildStubTUIClaude } from '@atc/app/test-utils/build-stub-tui-claude';
import { writeStubProgram } from '@atc/core/test-utils/write-stub-program';
import { readClaudeTurnLines } from '@atc/harness-claude/test-utils/read-claude-turn-lines';
import { createTempDir } from '@zgeoff/testing/fs';
import invariant from 'tiny-invariant';
import { writeStandInTurn } from '../verify/write-stand-in-turn.ts';

// Installs the stand-in claude as `bun verify` does, with the headless entry behind its `-p` branch.
function setupTest() {
  const home = createTempDir('atc-verify-headless-stand-in-').path;
  const cliEntry = join(home, 'cli.ts');
  const entry = join(import.meta.dir, 'run-headless-stand-in.ts');

  writeFileSync(cliEntry, '');
  writeFileSync(join(home, 'fake-claude-turn-delays'), '{"resultMs":0,"wakeMs":0}');

  const bin = writeStubProgram(
    home,
    'claude',
    buildStubTUIClaude(cliEntry, 'per-session', undefined, {
      headless: [process.execPath, entry, cliEntry],
    }),
  );

  const runTurn = async (args: readonly string[], prompt: string) => {
    const subprocess = Bun.spawn([bin, '-p', '--output-format', 'stream-json', ...args], {
      env: { HOME: home, PATH: '/usr/bin:/bin', ATC_SESSION_ID: 's-1' },
      stdin: new TextEncoder().encode(prompt),
      stdout: 'pipe',
      stderr: 'ignore',
    });

    const stdout = await new Response(subprocess.stdout).text();

    await subprocess.exited;

    return stdout.split('\n').filter((line) => line !== '');
  };

  return { home, runTurn };
}

test("it reads a resumed turn's usage as one unit, from the stand-in's running totals", async () => {
  const ctx = setupTest();

  const firstLines = await ctx.runTurn(['--verbose'], 'one');

  const first = readClaudeTurnLines(firstLines).at(-1);

  invariant(first?.kind === 'end');

  const lines = await ctx.runTurn(['--verbose', '--resume', 'fake-s-1'], 'two');

  expect(readClaudeTurnLines(lines, first.totals).at(-1)).toStrictEqual({
    kind: 'end',
    end: expect.objectContaining({
      kind: 'result',
      result: 'GOT:two',
      usage: expect.objectContaining({ inputTokens: 100, outputTokens: 10 }),
    }),
    totals: expect.objectContaining({ inputTokens: 200, outputTokens: 20 }),
  });
});

test('it writes both results of a background turn to its stdout, the second after the first', async () => {
  const ctx = setupTest();

  writeStandInTurn(ctx.home, 'background');

  const lines = await ctx.runTurn(['--verbose'], 'check the hangar');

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
