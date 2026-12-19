import type { BrokerGrant, BrokerGrantScope } from '@atc/plugin-api';
import type { ImpdOutput } from '../impd/impd-procedure';

type ImpdGrant = ImpdOutput<'grants.details'>[number];

export function toBrokerGrant(grant: Pick<ImpdGrant, 'secret' | 'scope' | 'filter'>): BrokerGrant {
  const filter = grant.filter;

  return {
    secret: grant.secret,
    scope: grant.scope === null ? null : toBrokerGrantScope(grant.scope),
    filter:
      filter === null
        ? null
        : {
            ...(filter.methods === undefined ? {} : { methods: [...filter.methods] }),
            ...(filter.paths === undefined ? {} : { paths: [...filter.paths] }),
          },
  };
}

type ImpdScope = NonNullable<ImpdGrant['scope']>;

// @impz/client 9.0.0-rc.1 types no owner on a grant's scope, though impd answers one. This turns to
// never, failing the build, once the client types it: then read the owner from the scope directly.
type OwnedImpdScope = 'owner' extends keyof ImpdScope
  ? never
  : ImpdScope & { readonly owner?: unknown };

// A scope that names no owner reaches no repo, so it reads as none.
function toBrokerGrantScope(scope: OwnedImpdScope): BrokerGrantScope | null {
  if (typeof scope.owner !== 'string') {
    return null;
  }

  return {
    kind: scope.kind,
    owner: scope.owner,
    repositories: scope.repositories === 'all' ? 'all' : [...scope.repositories],
  };
}
