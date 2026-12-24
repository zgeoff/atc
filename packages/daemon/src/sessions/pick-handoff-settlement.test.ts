import { expect, test } from 'bun:test';
import { pickHandoffSettlement } from './pick-handoff-settlement';

test.each<{
  isCancelled: boolean;
  isStored: boolean;
  settlement: ReturnType<typeof pickHandoffSettlement>;
}>([
  { isCancelled: false, isStored: true, settlement: 'exited' },
  { isCancelled: false, isStored: false, settlement: 'unstored' },
  { isCancelled: true, isStored: true, settlement: 'released' },
  { isCancelled: true, isStored: false, settlement: 'released' },
])(
  'it settles an exited handoff as $settlement when cancelled is $isCancelled and stored is $isStored',
  (row) => {
    expect(pickHandoffSettlement(row.isCancelled, row.isStored)).toBe(row.settlement);
  },
);
