import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export type StandInStart = 'permission' | 'turn-done';

// A stand-in that finds this file reports the hook events in it in place of its permission prompt.
export function writeStandInStart(home: string, start: StandInStart): { start: StandInStart } {
  const file = join(home, 'fake-claude-events.jsonl');

  if (start === 'permission') {
    rmSync(file, { force: true });
  } else {
    writeFileSync(file, `${JSON.stringify({ hook_event_name: 'Stop' })}\n`);
  }

  return { start };
}
