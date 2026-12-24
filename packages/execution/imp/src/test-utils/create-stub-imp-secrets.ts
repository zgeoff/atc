import type { BrokerGrant } from '@atc/plugin-api';
import { isHostNameAllowed } from '@atc/plugin-api';
import { toImpIdentity } from '../client/to-imp-identity';
import { toImpSecret } from '../client/to-imp-secret';
import type { ImpdListedSecret } from '../client/to-imp-secret';
import { buildImpdRefusal } from '../impd/build-impd-refusal';
import type { ImpdBareRefusalCode, ImpdOutput } from '../impd/impd-procedure';
import type { ImpIdentity, ImpSecret, ImpSecretRule } from '../port/imp-port';
import { ImpPortError } from '../port/imp-port-error';
import { buildNotFound } from './build-not-found';
import type { StubImpFleet } from './create-stub-imp-fleet';

// impd lets a caller grant only the secrets its identity covers.
export interface StubImpSecrets {
  readonly readIdentity: () => Promise<ImpIdentity>;
  readonly readSecrets: () => Promise<readonly ImpSecret[]>;
  readonly readGrants: (name: string) => Promise<readonly string[]>;
  readonly readGrantDetails: (name: string) => Promise<readonly BrokerGrant[]>;
  readonly createGrant: (name: string, secret: string) => Promise<void>;
  readonly removeGrant: (name: string, secret: string) => Promise<boolean>;

  readonly setIdentity: (identity: ImpIdentity) => void;

  readonly createSecret: (
    name: string,
    kind: ImpSecret['kind'],
    rules: readonly ImpSecretRule[],
    oauth?: ImpSecret['oauth'],
  ) => void;

  // As a rebind does, no token's grantable list covers the secret any longer.
  readonly updateSecret: (name: string, rules: readonly ImpSecretRule[]) => void;

  readonly removeSecret: (name: string) => void;
  readonly setGrantRemovalFailure: (
    code: ImpdBareRefusalCode<'grants.remove'> | 'UNREACHABLE' | null,
  ) => void;
}

interface StubImpSecretsOptions {
  readonly calls: string[];
  readonly fleet: StubImpFleet;
}

export function createStubImpSecrets(deps: StubImpSecretsOptions): StubImpSecrets {
  let identity: ImpIdentity = {
    kind: 'token',
    name: 'atc',
    scope: 'manage',
    imps: ['atc-*'],
    grantable: [],
  };

  // impd ties a token's grantable list to each secret's generation, so a secret rebound or
  // removed after the identity was set is no longer grantable through that list.
  const staleGrantable = new Set<string>();
  const secrets = new Map<string, Omit<ImpSecret, 'imps'>>();

  let grantRemovalFailure: ImpdBareRefusalCode<'grants.remove'> | 'UNREACHABLE' | null = null;
  const calls = deps.calls;
  const fleet = deps.fleet;

  // impd runs the scope and pattern checks before it looks anything up, so an out-of-scope caller
  // gets FORBIDDEN even when the imp or secret does not exist.
  const findGrantRefusal = (name: string, secret: string): ImpPortError | null => {
    const patterns = identity.imps;

    if (identity.scope !== 'manage') {
      return buildImpdRefusal(
        'grants.add',
        {
          code: 'FORBIDDEN',
          data: {
            reason: 'scope',
            closest: null,
          },
        },
        'the caller cannot manage grants',
      );
    }

    if (patterns !== null && !isHostNameAllowed(patterns, name)) {
      return buildImpdRefusal(
        'grants.add',
        { code: 'FORBIDDEN', data: { reason: 'imp_out_of_scope', closest: null } },
        `imp ${name} is outside the caller's patterns`,
      );
    }

    if (patterns !== null && (!identity.grantable.includes(secret) || staleGrantable.has(secret))) {
      return buildImpdRefusal(
        'grants.add',
        {
          code: 'FORBIDDEN',
          data: {
            reason: 'not_grantable',
            closest: null,
          },
        },
        `the caller cannot grant ${secret}`,
      );
    }

    if (!fleet.imps.has(name)) {
      return buildNotFound('grants.add', name);
    }

    if (!secrets.has(secret)) {
      return buildImpdRefusal(
        'grants.add',
        {
          code: 'NOT_FOUND',
          data: {
            kind: 'secret',
            name: secret,
          },
        },
        `no secret ${secret}`,
      );
    }

    return null;
  };

  const removeGrants = (secret: string): void => {
    for (const imp of fleet.imps.values()) {
      imp.grants.delete(secret);
    }
  };

  return {
    readIdentity: () => {
      calls.push('tokens.whoami');

      return Promise.resolve(
        toImpIdentity({
          kind: identity.kind,
          name: identity.name,
          scope: identity.scope,
          imps: identity.imps,
          grantable: identity.grantable,
        }),
      );
    },

    readSecrets: () => {
      calls.push('secrets.list');

      return Promise.resolve(
        [...secrets.values()].map((secret) => {
          const imps = [...fleet.imps.values()]
            .filter((imp) => imp.grants.has(secret.name))
            .map((imp) => imp.name);

          const listed: ImpdListedSecret = {
            name: secret.name,
            kind: secret.kind === 'oauth' ? 'oauth' : 'static',
            rules: secret.rules.map((rule) => ({
              host: rule.host,
              header: rule.header,
              scheme: rule.scheme,
              ...(rule.user === undefined ? {} : { user: rule.user }),
            })),
            imps,
            ...(secret.oauth === undefined
              ? {}
              : { oauth: { status: secret.oauth.status, idClaims: secret.oauth.idClaims } }),
          };

          return toImpSecret(listed);
        }),
      );
    },

    readGrants: (name) => {
      calls.push(`grants.listNames ${name}`);

      const imp = fleet.imps.get(name);

      if (imp === undefined) {
        return Promise.reject(buildNotFound('grants.listNames', name));
      }

      const grants: ImpdOutput<'grants.listNames'> = [...imp.grants];

      return Promise.resolve(grants);
    },

    readGrantDetails: (name) => {
      calls.push(`grants.list ${name}`);

      const imp = fleet.imps.get(name);

      if (imp === undefined) {
        return Promise.reject(buildNotFound('grants.list', name));
      }

      return Promise.resolve(
        [...imp.grants].map((secret) => ({ secret, scope: null, filter: null })),
      );
    },

    createGrant: (name, secret) => {
      calls.push(`grants.add ${name} ${secret}`);

      const refusal = findGrantRefusal(name, secret);

      if (refusal !== null) {
        return Promise.reject(refusal);
      }

      const imp = fleet.getImp(name);

      const hosts = new Set(secrets.get(secret)?.rules.map((rule) => rule.host));

      const clash = [...imp.grants].find(
        (held) =>
          held !== secret && (secrets.get(held)?.rules ?? []).some((rule) => hosts.has(rule.host)),
      );

      if (clash !== undefined) {
        return Promise.reject(
          buildImpdRefusal(
            'grants.add',
            {
              code: 'CONFLICT',
              data: {
                kind: 'grant',
                name: `${name}/${clash}`,
              },
            },
            `grant ${clash} covers a host of ${secret}`,
          ),
        );
      }

      imp.grants.add(secret);

      return Promise.resolve();
    },

    removeGrant: (name, secret) => {
      calls.push(`grants.remove ${name} ${secret}`);

      if (grantRemovalFailure !== null) {
        return Promise.reject(
          new ImpPortError(grantRemovalFailure, 'impd did not remove the grant'),
        );
      }

      const refusal = findGrantRefusal(name, secret);

      if (refusal !== null) {
        return Promise.reject(refusal);
      }

      return Promise.resolve(fleet.getImp(name).grants.delete(secret));
    },

    setIdentity: (next) => {
      identity = next;

      staleGrantable.clear();
    },

    createSecret: (name, kind, rules, oauth) => {
      secrets.set(name, { name, kind, rules, ...(oauth === undefined ? {} : { oauth }) });
    },

    updateSecret: (name, rules) => {
      const secret = secrets.get(name);

      if (secret === undefined) {
        throw new Error(`no secret ${name}`);
      }

      secrets.set(name, { ...secret, rules });

      removeGrants(name);

      staleGrantable.add(name);
    },

    removeSecret: (name) => {
      secrets.delete(name);

      removeGrants(name);

      staleGrantable.add(name);
    },

    setGrantRemovalFailure: (code) => {
      grantRemovalFailure = code;
    },
  };
}
