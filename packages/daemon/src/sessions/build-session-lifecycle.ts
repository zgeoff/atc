import type { SessionState } from '@atc/protocol';
import type { SessionLifecycle } from '@atcx/contract';

interface LifecycleFacts {
  readonly desired: SessionLifecycle['desired'];
  readonly vm: SessionLifecycle['vm'];
  readonly attachment: SessionLifecycle['attachment'];

  readonly suspended: boolean;
  readonly hasHarness: boolean;
  readonly mode: 'pty' | 'headless';
  readonly state: SessionState;
  readonly endUnconfirmed: boolean;
}

export function buildSessionLifecycle(facts: Readonly<LifecycleFacts>): SessionLifecycle {
  const running = facts.hasHarness || (facts.mode === 'headless' && facts.state !== 'exited');
  let harness: SessionLifecycle['harness'] = 'exited';

  if (running) {
    harness = 'running';
  } else if (facts.suspended && facts.vm === 'asleep') {
    harness = 'suspended';
  }

  const lifecycle = {
    desired: facts.desired,
    vm: facts.vm,
    harness,
    attachment: facts.attachment,
  };

  return harness === 'exited' ? { ...lifecycle, endConfirmed: !facts.endUnconfirmed } : lifecycle;
}
