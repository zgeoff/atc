import { parseArgs } from 'node:util';

export interface AgentSession {
  readonly agentSessionID: string;
  readonly isResumed: boolean;
}

// A run with no `--resume` starts a new conversation, as real Claude does, so a turn that atc forgot
// to resume reads as a counter restart in its usage.
export function pickAgentSession(args: readonly string[], atcSessionID: string): AgentSession {
  const parsed = parseArgs({
    args: [...args],
    options: { resume: { type: 'string' } },
    strict: false,
    allowPositionals: true,
  });

  const resumed = parsed.values.resume;

  // Without strict mode, parseArgs takes the flag after a bare `--resume` as its value.
  if (typeof resumed !== 'string' || resumed.startsWith('-')) {
    return { agentSessionID: `fake-${atcSessionID}`, isResumed: false };
  }

  return { agentSessionID: resumed, isResumed: true };
}
