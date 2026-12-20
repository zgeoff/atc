interface OpenableSession {
  readonly alive: boolean;
  readonly mode?: string | undefined;
  readonly state: string;
}

// A listed session's `alive` says whether an agent process runs. A headless session runs none
// between turns, yet takes prompts until its state is exited.
export function isSessionOpen(session: OpenableSession): boolean {
  return session.mode === 'headless' ? session.state !== 'exited' : session.alive;
}
