import { pickTerminalExitOutcome } from './pick-terminal-exit-outcome';
import type { TerminalExitOutcome, TerminalExitResult } from './types';

// A cancel can land after the exit wins the race, and still takes the handoff turn back.
export function pickEjectOutcome(
  raced: TerminalExitResult | 'cancelled',
  isCancelled: boolean,
): TerminalExitOutcome | 'cancelled' {
  return isCancelled || raced === 'cancelled' ? 'cancelled' : pickTerminalExitOutcome(raced);
}
