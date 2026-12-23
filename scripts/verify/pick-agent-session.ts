export interface AgentSession {
  readonly agentSessionID: string;
  readonly isResumed: boolean;
}

// A run with no `--resume` starts a new conversation, as real Claude does, so a turn that atc forgot
// to resume reads as a counter restart in its usage.
export function pickAgentSession(args: readonly string[], atcSessionID: string): AgentSession {
  const resumed = args[args.indexOf('--resume') + 1];

  if (!args.includes('--resume') || resumed === undefined) {
    return { agentSessionID: `fake-${atcSessionID}`, isResumed: false };
  }

  return { agentSessionID: resumed, isResumed: true };
}
