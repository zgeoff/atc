import type { HarnessExit } from '@atc/plugin-api';
import { AtcError } from '@atcx/contract/light';

interface BrokerRefusal {
  readonly refusal: AtcError;
  readonly exit: HarnessExit;
}

// impd says why its broker is not ready in the refusal's message alone.
export function buildBrokerRefusal(name: string, detail: string): BrokerRefusal {
  return {
    refusal: new AtcError(
      'broker_not_ready',
      `imp ${name} refused to start the harness: its credential broker is not ready (${detail})`,
      { imp: name, detail },
    ),
    exit: { exitCode: 1, reason: 'ended', detail: `imp broker not ready (${detail})` },
  };
}
