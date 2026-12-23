import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { StandInTurn } from './build-headless-stream.ts';
import { standInTurnFile } from './constants.ts';

// A headless stand-in that finds no file ends its turn with a result.
export function writeStandInTurn(home: string, turn: StandInTurn): { turn: StandInTurn } {
  const file = join(home, standInTurnFile);

  if (turn === 'result') {
    rmSync(file, { force: true });
  } else {
    writeFileSync(file, `${turn}\n`);
  }

  return { turn };
}
