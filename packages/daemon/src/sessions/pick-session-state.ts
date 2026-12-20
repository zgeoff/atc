import type { SessionState } from '@atc/protocol';
import type { SessionLifecycle } from '@atcx/contract';
import { match } from 'ts-pattern';

// A headless session runs no process between turns yet stays open for its next turn, so only its
// own state says it ended.
export function pickSessionState(
  mode: 'pty' | 'headless',
  lifecycle: Readonly<SessionLifecycle>,
  attention: SessionState,
): SessionState {
  return match(mode)
    .with('headless', () => attention)
    .with('pty', () => (lifecycle.harness === 'running' ? attention : 'exited'))
    .exhaustive();
}
