import type { BrokerGrant } from '@atc/plugin-api';
import type { ImpdOutput } from '../impd/impd-procedure';

type ImpdGrant = ImpdOutput<'grants.details'>[number];

export function toBrokerGrant(grant: Pick<ImpdGrant, 'secret' | 'scope' | 'filter'>): BrokerGrant {
  const scope = grant.scope;

  return {
    secret: grant.secret,
    scope:
      scope === null
        ? null
        : {
            kind: scope.kind,
            repositories: scope.repositories === 'all' ? 'all' : [...scope.repositories],
          },
    isFiltered: grant.filter !== null,
  };
}
