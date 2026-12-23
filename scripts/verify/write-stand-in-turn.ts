import { renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { match } from 'ts-pattern';
import type { StandInTurn } from './build-headless-stream.ts';
import { standInTurnFile } from './constants.ts';

// A headless stand-in that finds no file ends its turn with a result.
export function writeStandInTurn(home: string, turn: StandInTurn): { turn: StandInTurn } {
  const file = join(home, standInTurnFile);

  match(turn)
    .with('result', () => {
      rmSync(file, { force: true });
    })
    .with('error', 'no-result', 'background', (kind) => {
      // A rename replaces the file whole, so a stand-in that starts mid-write never reads it empty.
      writeFileSync(`${file}.tmp`, `${kind}\n`);
      renameSync(`${file}.tmp`, file);
    })
    .exhaustive();

  return { turn };
}
