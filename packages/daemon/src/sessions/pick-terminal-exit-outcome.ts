import { match } from 'ts-pattern';
import type { TerminalExitOutcome, TerminalExitResult } from './types';

// A wait that fails proves no exit, so it counts as a process still alive.
export function pickTerminalExitOutcome(exit: TerminalExitResult): TerminalExitOutcome {
  return match(exit)
    .with({ status: 'fulfilled', value: true }, () => 'exited' as const)
    .with({ status: 'fulfilled', value: false }, { status: 'rejected' }, () => 'alive' as const)
    .exhaustive();
}
