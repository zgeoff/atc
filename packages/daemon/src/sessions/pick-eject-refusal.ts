import { match } from 'ts-pattern';

interface EjectFacts {
  readonly hasHeadless: boolean;
  readonly hasResumableTranscript: boolean;

  // A session with no runtime, no terminal or no agent session id yet has nothing to hand to a
  // headless run.
  readonly hasRuntime: boolean;
  readonly hasTerminal: boolean;
  readonly hasAgentSession: boolean;
}

// The eject's own refusals, each of which leaves the terminal running, or null to go on.
export function pickEjectRefusal(
  facts: EjectFacts,
): 'unsupported' | 'no_transcript' | 'missing' | null {
  return match(facts)
    .with({ hasHeadless: false }, () => 'unsupported' as const)
    .with({ hasResumableTranscript: false }, () => 'no_transcript' as const)
    .with(
      { hasRuntime: false },
      { hasTerminal: false },
      { hasAgentSession: false },
      () => 'missing' as const,
    )
    .otherwise(() => null);
}
