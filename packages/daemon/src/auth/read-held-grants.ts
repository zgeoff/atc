import type { BrokerGrant, CredentialBroker } from '@atc/plugin-api';
import type { AuthBinding } from './build-auth-binding';
import { isScopedBinding } from './is-scoped-binding';

// Only a scoped binding passed the broker's grant scope check, and a broker without that feature
// answers no scope for a grant.
export async function readHeldGrants(
  host: CredentialBroker,
  hostName: string,
  binding: Pick<AuthBinding, 'secrets' | 'takesSessionRepo'>,
): Promise<readonly BrokerGrant[]> {
  if (isScopedBinding(binding)) {
    return host.readGrantDetails(hostName);
  }

  const names = await host.readGrants(hostName);

  return names.map((secret) => ({ secret, scope: null, isFiltered: false }));
}
