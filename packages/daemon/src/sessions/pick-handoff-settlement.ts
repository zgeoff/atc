import { match } from 'ts-pattern';

// A cancel takes the handoff back until both the terminal's exit and the handoff turn's write are
// known, so a write the store refuses after a stop fails nothing that the stop already settled.
export function pickHandoffSettlement(
  isCancelled: boolean,
  isStored: boolean,
): 'released' | 'exited' | 'unstored' {
  return match({ isCancelled, isStored })
    .with({ isCancelled: true }, () => 'released' as const)
    .with({ isStored: true }, () => 'exited' as const)
    .otherwise(() => 'unstored' as const);
}
