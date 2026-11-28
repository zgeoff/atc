import type { SessionViewState } from './session-state';

export function countSessionStates(
  list: readonly { readonly state: SessionViewState }[],
): Record<SessionViewState, number> {
  const counts = { idle: 0, working: 0, blocked: 0, done: 0, error: 0, exited: 0, unknown: 0 };

  for (const session of list) {
    counts[session.state]++;
  }

  return counts;
}
