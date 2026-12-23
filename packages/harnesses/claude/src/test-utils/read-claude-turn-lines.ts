import type { TurnReading } from '@atc/plugin-api';
import type { TurnUsage } from '@atcx/contract';
import { createClaudeTurnReader } from '../headless/create-claude-turn-reader';

// Reads a headless turn's stream-json lines as atc's turn reader does, so a stand-in claude outside
// this package can check that its lines read as a real turn's.
export function readClaudeTurnLines(
  lines: readonly string[],
  priorTotals?: TurnUsage,
): TurnReading[] {
  const request = priorTotals === undefined ? {} : { priorTotals };
  const reader = createClaudeTurnReader(request);

  return lines.flatMap((line) => reader.readLine(line));
}
