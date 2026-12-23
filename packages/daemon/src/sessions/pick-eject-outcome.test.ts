import { expect, test } from 'bun:test';
import { pickEjectOutcome } from './pick-eject-outcome';

test.each([
  { raced: { status: 'fulfilled', value: true } as const, isCancelled: false, outcome: 'exited' },
  { raced: { status: 'fulfilled', value: false } as const, isCancelled: false, outcome: 'alive' },
  {
    raced: { status: 'rejected', reason: new Error('the wait failed') } as const,
    isCancelled: false,
    outcome: 'alive',
  },
  { raced: 'cancelled' as const, isCancelled: true, outcome: 'cancelled' },
  { raced: { status: 'fulfilled', value: true } as const, isCancelled: true, outcome: 'cancelled' },
])('it picks $outcome for a race that answered $raced with a cancel of $isCancelled', (row) => {
  expect(pickEjectOutcome(row.raced, row.isCancelled)).toBe(row.outcome);
});
