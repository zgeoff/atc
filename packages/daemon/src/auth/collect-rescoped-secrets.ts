import { isDeepStrictEqual } from 'node:util';
import type { BrokerGrant } from '@atc/plugin-api';
import type { BoundSecret } from './build-auth-binding';

// The scoped secrets a host holds under another scope than the binding gives.
export function collectRescopedSecrets(
  bound: readonly BoundSecret[],
  held: readonly BrokerGrant[],
): string[] {
  const heldBySecret = new Map(held.map((grant) => [grant.secret, grant]));

  return bound
    .filter((secret) => {
      const grant = heldBySecret.get(secret.secret);

      return (
        secret.scope !== undefined &&
        grant !== undefined &&
        !isDeepStrictEqual(grant.scope, secret.scope)
      );
    })
    .map((secret) => secret.secret);
}
