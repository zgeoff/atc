import { expect, test } from 'bun:test';
import { buildAuthBinding } from '@atc/daemon';
import { buildMockAuthProfile } from '@atc/plugin-api/test-utils/build-mock-auth-profile';
import invariant from 'tiny-invariant';
import { buildShippedDaemonOptions } from './build-shipped-daemon-options';

function setupTest() {
  return {
    options: buildShippedDaemonOptions({}),
    buildOptions: buildShippedDaemonOptions,
  };
}

test('it hashes a binding that holds the old imp placeholder as the binding that holds the current one, under the list the daemon options carry', () => {
  const ctx = setupTest();
  const legacyBrokerPlaceholders = ctx.options.legacyBrokerPlaceholders;

  const gateway = {
    id: 'glm',
    baseURL: 'https://api.z.ai/api/anthropic',
    auth: { profiles: ['gh'], placeholderEnv: {} },
  };

  const legacy = buildAuthBinding(
    gateway,
    new Map([
      [
        'gh',
        buildMockAuthProfile({
          name: 'gh',
          secret: 'gh',
          kind: 'github',
          env: { GH_TOKEN: 'imp-broker-placeholder' },
        }),
      ],
    ]),
    legacyBrokerPlaceholders,
    null,
  );

  const current = buildAuthBinding(
    gateway,
    new Map([
      [
        'gh',
        buildMockAuthProfile({
          name: 'gh',
          secret: 'gh',
          kind: 'github',
          env: { GH_TOKEN: 'broker-placeholder' },
        }),
      ],
    ]),
    legacyBrokerPlaceholders,
    null,
  );

  invariant('binding' in legacy && 'binding' in current, 'expected both selections to resolve');

  expect(legacy.binding.hash).toStrictEqual(current.binding.hash);
});

test('it passes the legacy placeholders of the shipped execution plugins to the daemon', () => {
  const ctx = setupTest();

  expect(ctx.buildOptions({ build: 'x' })).toStrictEqual({
    build: 'x',
    legacyBrokerPlaceholders: ['imp-broker-placeholder'],
  });
});
