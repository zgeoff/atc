export interface EjectFacts {
  readonly isListed: boolean;
  readonly canProceed: boolean;
  readonly hasHeadless: boolean;
  readonly isResumable: boolean;

  // The session runs a terminal with a captured agent session id, the one the eject started with.
  readonly hasSameTerminal: boolean;
}

export type EjectRefusal = 'missing' | 'unsupported' | 'no_transcript';

// The eject checks these before it stores the handoff turn, and again before it kills the terminal,
// since the session can change while the turn is stored.
export function pickEjectRefusal(facts: EjectFacts): EjectRefusal | null {
  if (!facts.isListed || !facts.canProceed) {
    return 'missing';
  }

  if (!facts.hasHeadless) {
    return 'unsupported';
  }

  if (!facts.isResumable) {
    return 'no_transcript';
  }

  return facts.hasSameTerminal ? null : 'missing';
}
