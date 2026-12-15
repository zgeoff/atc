import { isDeepStrictEqual } from 'node:util';
import type { BrokerGrant } from '@atc/plugin-api';
import type { BoundSecret } from './build-auth-binding';

type RebindGrantStep =
  | { readonly kind: 'keep'; readonly secret: string }
  | { readonly kind: 'grant'; readonly secret: BoundSecret }
  | { readonly kind: 'regrant'; readonly secret: BoundSecret; readonly held: BrokerGrant }
  | { readonly kind: 'revoke'; readonly secret: string };

// A held grant of a scoped secret is granted again when its scope differs from the binding's, or
// when it holds a filter, since a grant carries both and granting again replaces them.
export function planRebindGrants(
  bound: readonly BoundSecret[],
  held: readonly BrokerGrant[],
): RebindGrantStep[] {
  const heldBySecret = new Map(held.map((grant) => [grant.secret, grant]));
  const boundNames = new Set(bound.map((secret) => secret.secret));

  const granted = bound.map((secret): RebindGrantStep => {
    const grant = heldBySecret.get(secret.secret);

    if (grant === undefined) {
      return { kind: 'grant', secret };
    }

    if (
      secret.scope !== undefined &&
      (grant.filter !== null || !isDeepStrictEqual(grant.scope, secret.scope))
    ) {
      return { kind: 'regrant', secret, held: grant };
    }

    return { kind: 'keep', secret: secret.secret };
  });

  const revoked = held
    .filter((grant) => !boundNames.has(grant.secret))
    .map((grant): RebindGrantStep => ({ kind: 'revoke', secret: grant.secret }));

  return [...granted, ...revoked];
}
