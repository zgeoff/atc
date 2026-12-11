import { expect, test } from 'bun:test';
import { parseConfig } from '@atc/config';
import { PI_CONFIG_PLUGIN } from './pi-config-plugin';

test.each([
  ['with', { apiKeyHelper: 'notes-key' }],
  ['without', {}],
])('it reads the auth profiles of a pi entry %s apiKeyHelper', (_label, helper) => {
  const config = parseConfig([PI_CONFIG_PLUGIN], {
    authProfiles: {
      claude: {
        secret: 'claude-setup-token',
        host: 'api.anthropic.com',
        header: 'authorization',
        scheme: 'bearer',
      },
    },
    agents: { pi: { kind: 'pi', auth: { profiles: ['claude'] }, ...helper } },
  });

  expect({ errors: config.agentErrors, auth: config.agents[0]?.auth }).toStrictEqual({
    errors: [],
    auth: { profiles: ['claude'], placeholderEnv: {} },
  });
});

test.each([
  [
    'no profiles',
    { profiles: [] },
    'agents.pi: auth must be an object with a non-empty profiles array',
  ],
  [
    'a placeholderEnv',
    { profiles: ['claude'], placeholderEnv: { ANTHROPIC_API_KEY: 'claude' } },
    'agents.pi: auth.placeholderEnv cannot be set: atc sets the variable of each profile of a pi entry',
  ],
  ['an unknown profile', { profiles: ['notes'] }, expect.stringContaining('agents.pi: auth: ')],
])('it refuses the auth of a pi entry with %s', (_label, auth, error) => {
  const config = parseConfig([PI_CONFIG_PLUGIN], {
    authProfiles: {
      claude: {
        secret: 'claude-setup-token',
        host: 'api.anthropic.com',
        header: 'authorization',
        scheme: 'bearer',
      },
    },
    agents: { pi: { kind: 'pi', auth } },
  });

  expect(config.agentErrors).toStrictEqual([error]);
});
