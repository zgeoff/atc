import type { SessionState } from '@atc/protocol';
import type { SessionLifecycle } from '@atcx/contract';

export function pickSessionState(
  lifecycle: Readonly<SessionLifecycle>,
  attention: SessionState,
): SessionState {
  return lifecycle.harness === 'running' ? attention : 'exited';
}
