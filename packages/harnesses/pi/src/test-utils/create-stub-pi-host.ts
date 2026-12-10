import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export type StubPiStep =
  | { readonly text: string }
  | { readonly tool: string; readonly args: Readonly<Record<string, unknown>> }
  | { readonly exit: number }
  | { readonly hang: true };

interface StubPiHost {
  // The command a pi adapter runs as atc, which starts the stand-in host.
  readonly atcArgv: readonly string[];

  // The entry's args, which name the script of answers.
  readonly args: readonly string[];

  // True once the turn's model has reached its hang step.
  readonly probeHang: (turn: number) => boolean;
}

// A stand-in pi host whose model gives the answers listed for each turn, by turn number.
export function createStubPiHost(
  directory: string,
  turns: Readonly<Record<number, readonly StubPiStep[]>>,
): StubPiHost {
  const scriptPath = join(directory, 'stub-pi-answers.json');

  writeFileSync(scriptPath, JSON.stringify(turns));

  return {
    atcArgv: [process.execPath, join(import.meta.dir, 'run-stub-pi-host.ts')],
    args: [scriptPath],
    probeHang: (turn) => existsSync(join(directory, `turn-${turn}-hung`)),
  };
}
