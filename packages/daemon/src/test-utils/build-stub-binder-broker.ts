import type {
  BrokerGrant,
  BrokerHost,
  BrokerIdentity,
  BrokerSecret,
  BrokerSecretKind,
  BrokerSecretRule,
  CredentialBroker,
} from '@atc/plugin-api';
import { CredentialBrokerError, isHostNameAllowed } from '@atc/plugin-api';
import { match } from 'ts-pattern';

export interface StubBinderBroker extends CredentialBroker {
  readonly calls: string[];

  readonly setOutdated: (outdated: boolean) => void;

  // A broker without grant scopes refuses every grant scope check and every read of grant details.
  readonly setGrantScopes: (supported: boolean) => void;

  // Adds a filter to a grant the host holds, as a grant made outside atc can carry.
  readonly updateGrantFilter: (hostName: string, secret: string) => void;

  // Clears a grant's scope, as the broker's upgrade does to a github-app grant that names no owner.
  readonly clearGrantScope: (hostName: string, secret: string) => void;
  readonly setIdentity: (identity: BrokerIdentity) => void;
  readonly createSecret: (
    name: string,
    kind: BrokerSecretKind,
    rules: readonly BrokerSecretRule[],
  ) => void;
  readonly updateSecret: (name: string, rules: readonly BrokerSecretRule[]) => void;
  readonly removeSecret: (name: string) => void;

  readonly setGrantRemovalFailure: (brokerCode: string | null) => void;

  readonly collectHostNames: () => string[];

  readonly buildRenamedBroker: (hostPrefix: string) => CredentialBroker;

  readonly holdCalls: () => void;

  readonly collectHeldCalls: () => string[];

  readonly waitForHeldCalls: (count: number) => Promise<readonly string[]>;

  readonly releaseCalls: () => void;
}

interface StubHost {
  readonly id: string;
  readonly grants: Map<string, BrokerGrant>;
}

export function buildStubBinderBroker(hostPrefix = 'atc-'): StubBinderBroker {
  const calls: string[] = [];

  const hosts = new Map<string, StubHost>();
  const secrets = new Map<string, BrokerSecret>();
  const staleGrantable = new Set<string>();

  let outdated = false;
  let grantScopes = true;

  let identity: BrokerIdentity = {
    name: 'atc-runtime',
    scope: 'manage',
    hosts: [`${hostPrefix}*`],
    grantable: [],
  };

  const held: { readonly call: string; readonly answer: () => void }[] = [];

  const heldWaits: {
    readonly count: number;
    readonly resolve: (calls: readonly string[]) => void;
  }[] = [];

  let holding = false;
  const collectHeldCalls = () => held.map((entry) => entry.call);

  const emitHeldCalls = (): void => {
    for (const wait of heldWaits.filter((entry) => held.length >= entry.count)) {
      heldWaits.splice(heldWaits.indexOf(wait), 1);
      wait.resolve(collectHeldCalls());
    }
  };

  let removalFailure: string | null = null;
  let nextID = 1;

  const findGrantRefusal = (hostName: string, secret: string): CredentialBrokerError | null => {
    const patterns = identity.hosts;

    if (identity.scope !== 'manage') {
      return new CredentialBrokerError('forbidden', 'the caller cannot manage grants', {
        provider: 'remote-vm',
        brokerCode: 'FORBIDDEN',
        data: { reason: 'scope' },
      });
    }

    if (patterns !== null && !isHostNameAllowed(patterns, hostName)) {
      return new CredentialBrokerError(
        'forbidden',
        `host ${hostName} is outside the caller's patterns`,
        { provider: 'remote-vm', brokerCode: 'FORBIDDEN', data: { reason: 'imp_out_of_scope' } },
      );
    }

    if (patterns !== null && (!identity.grantable.includes(secret) || staleGrantable.has(secret))) {
      return new CredentialBrokerError('forbidden', `the caller cannot grant ${secret}`, {
        provider: 'remote-vm',
        brokerCode: 'FORBIDDEN',
        data: { reason: 'not_grantable' },
      });
    }

    if (!hosts.has(hostName)) {
      return buildNotFound('host', hostName);
    }

    if (!secrets.has(secret)) {
      return buildNotFound('secret', secret);
    }

    return null;
  };

  const removeGrantsOf = (name: string): void => {
    for (const host of hosts.values()) {
      host.grants.delete(name);
    }

    staleGrantable.add(name);
  };

  const answerCall = <T>(call: string, read: () => T): Promise<T> => {
    calls.push(call);

    const answered = Promise.withResolvers<void>();

    if (holding) {
      held.push({ call, answer: answered.resolve });

      emitHeldCalls();
    } else {
      answered.resolve();
    }

    return answered.promise.then(read);
  };

  const buildBroker = (prefix: string): CredentialBroker => {
    const getHostName = (hostKey: string): string => `${prefix}${hostKey}`;

    return {
      hostPrefix: prefix,
      getHostName,
      describe: { name: 'remote-vm' },
      verifyVersion: () =>
        answerCall('verifyVersion', () => {
          if (outdated) {
            throw new CredentialBrokerError(
              'too_old',
              'the broker is older than the oldest this atc supports',
              { provider: 'remote-vm', brokerCode: 'IMPD_OUTDATED' },
            );
          }
        }),
      verifyGrantScopes: () =>
        answerCall('verifyGrantScopes', () => {
          if (!grantScopes) {
            throw new CredentialBrokerError('too_old', 'the broker lacks the grantScopes feature', {
              provider: 'remote-vm',
              brokerCode: 'IMPD_OUTDATED',
            });
          }
        }),
      readIdentity: () => answerCall('readIdentity', () => identity),
      readSecrets: () => answerCall('readSecrets', () => [...secrets.values()]),
      readGrants: (hostName) =>
        answerCall(`readGrants ${hostName}`, () => {
          const host = hosts.get(hostName);

          if (host === undefined) {
            throw buildNotFound('host', hostName);
          }

          return [...host.grants.keys()];
        }),
      readGrantDetails: (hostName) =>
        answerCall(`readGrantDetails ${hostName}`, () => {
          if (!grantScopes) {
            throw new CredentialBrokerError('refused', 'the broker answers no grant scopes', {
              provider: 'remote-vm',
              brokerCode: 'IMPD_OUTDATED',
            });
          }

          const host = hosts.get(hostName);

          if (host === undefined) {
            throw buildNotFound('host', hostName);
          }

          return [...host.grants.values()];
        }),
      createGrant: (hostName, secret, scope, filter) => {
        const call =
          scope === undefined
            ? `createGrant ${hostName} ${secret}`
            : `createGrant ${hostName} ${secret} ${scope.owner} ${JSON.stringify(scope.repositories)}`;

        return answerCall(call, () => {
          const refusal = findGrantRefusal(hostName, secret);

          if (refusal !== null) {
            throw refusal;
          }

          if (scope === undefined && secrets.get(secret)?.kind === 'github-app') {
            throw new CredentialBrokerError('refused', `a grant of ${secret} needs a scope`, {
              provider: 'remote-vm',
              brokerCode: 'BAD_REQUEST',
            });
          }

          hosts
            .get(hostName)
            ?.grants.set(secret, { secret, scope: scope ?? null, filter: filter ?? null });
        });
      },
      removeGrant: (hostName, secret) =>
        answerCall(`removeGrant ${hostName} ${secret}`, () => {
          if (removalFailure !== null) {
            throw new CredentialBrokerError(
              toBrokerCode(removalFailure),
              'the VM host did not remove the grant',
              { provider: 'remote-vm', brokerCode: removalFailure },
            );
          }

          const refusal = findGrantRefusal(hostName, secret);

          if (refusal !== null) {
            throw refusal;
          }

          return hosts.get(hostName)?.grants.delete(secret) ?? false;
        }),
      readHost: (hostName) =>
        answerCall(`readHost ${hostName}`, (): BrokerHost | null => {
          const host = hosts.get(hostName);

          return host === undefined ? null : { id: host.id, name: hostName };
        }),
      createHost: (hostKey) =>
        answerCall(`createHost ${getHostName(hostKey)}`, () => {
          const name = getHostName(hostKey);

          if (hosts.has(name)) {
            throw new CredentialBrokerError('refused', `host ${name} already exists`, {
              provider: 'remote-vm',
              brokerCode: 'CONFLICT',
              data: { kind: 'remote-vm', name },
            });
          }

          const host = { id: `host-${String(nextID)}`, grants: new Map<string, BrokerGrant>() };

          nextID += 1;

          hosts.set(name, host);

          return { id: host.id, name };
        }),
      destroyHost: (hostKey) =>
        answerCall(`destroyHost ${getHostName(hostKey)}`, () => {
          hosts.delete(getHostName(hostKey));
        }),
    };
  };

  return {
    ...buildBroker(hostPrefix),
    calls,
    holdCalls: () => {
      holding = true;
    },
    collectHeldCalls,
    waitForHeldCalls: (count) =>
      new Promise((resolve) => {
        heldWaits.push({ count, resolve });

        emitHeldCalls();
      }),
    releaseCalls: () => {
      holding = false;

      for (const entry of held.splice(0)) {
        entry.answer();
      }
    },
    setOutdated: (next) => {
      outdated = next;
    },
    setGrantScopes: (supported) => {
      grantScopes = supported;
    },
    updateGrantFilter: (hostName, secret) => {
      const grant = hosts.get(hostName)?.grants.get(secret);

      if (grant === undefined) {
        throw new Error(`host ${hostName} holds no grant of ${secret}`);
      }

      hosts.get(hostName)?.grants.set(secret, { ...grant, filter: { methods: ['GET'] } });
    },
    clearGrantScope: (hostName, secret) => {
      const grant = hosts.get(hostName)?.grants.get(secret);

      if (grant === undefined) {
        throw new Error(`host ${hostName} holds no grant of ${secret}`);
      }

      hosts.get(hostName)?.grants.set(secret, { ...grant, scope: null });
    },
    setIdentity: (next) => {
      identity = next;

      staleGrantable.clear();
    },
    createSecret: (name, kind, rules) => {
      secrets.set(name, { name, kind, rules });
    },
    updateSecret: (name, rules) => {
      const secret = secrets.get(name);

      if (secret === undefined) {
        throw new Error(`no secret ${name}`);
      }

      secrets.set(name, { ...secret, rules });

      removeGrantsOf(name);
    },
    removeSecret: (name) => {
      secrets.delete(name);

      removeGrantsOf(name);
    },
    setGrantRemovalFailure: (brokerCode) => {
      removalFailure = brokerCode;
    },
    collectHostNames: () => [...hosts.keys()],
    buildRenamedBroker: (prefix) => buildBroker(prefix),
  };
}

function buildNotFound(kind: 'host' | 'secret', name: string): CredentialBrokerError {
  return new CredentialBrokerError('not_found', `no ${kind} ${name}`, {
    provider: 'remote-vm',
    brokerCode: 'NOT_FOUND',
    data: { kind, name },
  });
}

function toBrokerCode(code: string): CredentialBrokerError['code'] {
  return match(code)
    .returnType<CredentialBrokerError['code']>()
    .with('NOT_FOUND', () => 'not_found')
    .with('FORBIDDEN', () => 'forbidden')
    .with('UNAUTHORIZED', () => 'unauthorized')
    .with('UNREACHABLE', () => 'unreachable')
    .otherwise(() => 'refused');
}
