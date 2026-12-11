import { expect, test } from 'bun:test';
import { buildMockAgentEntry } from '@atc/config/test-utils/build-mock-agent-entry';
import { createPiAdapter } from './create-pi-adapter';

test('#findAuthSelection selects no credential for an entry with no auth', () => {
  const adapter = createPiAdapter(
    buildMockAgentEntry({ id: 'pi', kind: 'pi' }),
    ['atc'],
    new Map(),
  );

  expect(adapter.findAuthSelection?.()).toBeNull();
});

test.each([
  ['with no apiKeyHelper', {}, true],
  ['with an apiKeyHelper', { apiKeyHelper: 'notes-key' }, false],
])(
  "#findAuthSelection selects the broker's credential for an entry %s",
  (_label, helper, brokerRequired) => {
    const claude = {
      name: 'claude',
      secret: 'claude',
      kind: 'custom',
      host: 'api.anthropic.com',
      header: 'authorization',
      scheme: 'bearer',
      env: {},
      dependencies: [],
    } as const;

    const profiles = new Map([['claude', claude]]);

    const adapter = createPiAdapter(
      buildMockAgentEntry({
        id: 'pi',
        kind: 'pi',
        auth: { profiles: ['claude'], placeholderEnv: {} },
        ...helper,
      }),
      ['atc'],
      profiles,
    );

    expect(adapter.findAuthSelection?.()).toStrictEqual({
      gateway: {
        id: 'pi',
        baseURL: '',
        auth: {
          profiles: ['claude'],
          placeholderEnv: { ANTHROPIC_OAUTH_TOKEN: 'sk-ant-oat01-broker-placeholder' },
        },
      },
      profiles,
      brokerRequired,
    });
  },
);
