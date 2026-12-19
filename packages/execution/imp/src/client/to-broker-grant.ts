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

function toBrokerGrantScope(scope: ImpdScope): BrokerGrantScope {
  return {
    kind: scope.kind,
    owner: scope.owner,
    repositories: scope.repositories === 'all' ? 'all' : [...scope.repositories],
  };
}
