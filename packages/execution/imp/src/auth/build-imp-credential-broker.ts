import type { BrokerSecret, CredentialBroker } from '@atc/plugin-api';
import { CredentialBrokerError } from '@atc/plugin-api';
import { match } from 'ts-pattern';
import { IMPD_UPGRADE } from '../impd/impd-upgrade';
import type { ImpPort, ImpSecret, ImpView } from '../port/imp-port';
import { ImpPortError } from '../port/imp-port-error';

interface ImpBrokerHosts {
  readonly impPrefix: string;
  readonly getImpName: (hostKey: string) => string;
  readonly readImp: (hostName: string) => Promise<ImpView | null>;
  readonly createImp: (hostKey: string) => Promise<ImpView>;
  readonly destroyImp: (hostKey: string) => Promise<void>;
}

export function buildImpCredentialBroker(port: ImpPort, hosts: ImpBrokerHosts): CredentialBroker {
  return {
    hostPrefix: hosts.impPrefix,
    getHostName: hosts.getImpName,
    describe: {
      name: 'imp',
      renewSecret: (secret, kind) => `run impz secrets add ${secret} --kind ${kind} ... --replace`,
      upgrade: IMPD_UPGRADE,
    },
    verifyVersion: () => withBrokerErrors(() => port.verifyVersion()),
    readIdentity: () =>
      withBrokerErrors(async () => {
        const identity = await port.readIdentity();

        return {
          name: identity.name,
          scope: identity.scope,
          hosts: identity.imps,
          grantable: identity.grantable,
        };
      }),
    readSecrets: () =>
      withBrokerErrors(async () => {
        const secrets = await port.readSecrets();

        return secrets.map((secret) => toBrokerSecret(secret));
      }),
    verifyGrantScopes: () => withBrokerErrors(() => port.verifyGrantScopes()),
    readGrants: (hostName) => withBrokerErrors(() => port.readGrants(hostName)),
    readGrantDetails: (hostName) => withBrokerErrors(() => port.readGrantDetails(hostName)),
    createGrant: (hostName, secret, scope, filter) =>
      withBrokerErrors(() => port.createGrant(hostName, secret, scope, filter)),
    removeGrant: (hostName, secret) => withBrokerErrors(() => port.removeGrant(hostName, secret)),
    readHost: (hostName) =>
      withBrokerErrors(async () => {
        const imp = await hosts.readImp(hostName);

        return imp === null ? null : { id: imp.id, name: imp.name };
      }),
    createHost: (hostKey) =>
      withBrokerErrors(async () => {
        const imp = await hosts.createImp(hostKey);

        return { id: imp.id, name: imp.name };
      }),
    destroyHost: (hostKey) => withBrokerErrors(() => hosts.destroyImp(hostKey)),
  };
}

async function withBrokerErrors<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (error) {
    if (error instanceof ImpPortError) {
      throw new CredentialBrokerError(toBrokerCode(error.code), error.message, {
        provider: 'imp',
        brokerCode: error.code,
        data: error.data,
      });
    }

    throw error;
  }
}

function toBrokerCode(code: string): CredentialBrokerError['code'] {
  return match(code)
    .returnType<CredentialBrokerError['code']>()
    .with('NOT_FOUND', () => 'not_found')
    .with('FORBIDDEN', () => 'forbidden')
    .with('UNAUTHORIZED', () => 'unauthorized')
    .with('UNREACHABLE', () => 'unreachable')
    .with('IMPD_OUTDATED', () => 'too_old')
    .otherwise(() => 'refused');
}

function toBrokerSecret(secret: ImpSecret): BrokerSecret {
  const listed = { name: secret.name, kind: secret.kind, rules: secret.rules };

  return secret.oauth === undefined ? listed : { ...listed, oauth: secret.oauth };
}
