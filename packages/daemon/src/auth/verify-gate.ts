import { getSettledValue } from '@atc/core';
import type { CredentialBroker } from '@atc/plugin-api';
import { AtcError } from '@atcx/contract/light';
import type { AuthBinding } from './build-auth-binding';
import { collectSecretRuleMismatches } from './collect-secret-rule-mismatches';
import { verifyBrokerAuthority } from './verify-broker-authority';

export async function verifyGate(
  host: CredentialBroker,
  hostName: string,
  binding: AuthBinding,
): Promise<void> {
  const secrets = binding.secrets.map((secret) => secret.secret);
  const isScoped = binding.secrets.some((secret) => secret.scope !== undefined);

  const [authority, scopes, secretsRead] = await Promise.allSettled([
    verifyBrokerAuthority(host, { hostNames: [hostName], secrets }),
    isScoped ? host.verifyGrantScopes() : Promise.resolve(),
    host.readSecrets(),
  ]);

  getSettledValue(authority);
  getSettledValue(scopes);

  const held = getSettledValue(secretsRead);
  const mismatches = collectSecretRuleMismatches(binding.secrets, held);

  if (mismatches.length > 0) {
    throw new AtcError(
      'auth_secret_mismatch',
      `the broker holds ${mismatches.map((mismatch) => `${mismatch.secret} (${mismatch.reason})`).join(', ')} unlike the binding`,
      { mismatches },
    );
  }
}
