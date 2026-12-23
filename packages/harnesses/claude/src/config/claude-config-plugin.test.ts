import { expect, test } from 'bun:test';
import { collectAgents } from '@atc/config';
import type { AuthProfile } from '@atc/plugin-api';
import { buildMockAuthProfile } from '@atc/plugin-api/test-utils/build-mock-auth-profile';
import { CLAUDE_CONFIG_PLUGIN } from './claude-config-plugin';

test('it keeps a gateway whose auth selects profiles that cover its base URL host', () => {
  const authProfiles = new Map<string, AuthProfile>([
    ['glm', buildMockAuthProfile({ name: 'glm', host: 'api.z.ai' })],
  ]);

  expect(
    collectAgents(
      {
        glm: {
          kind: 'claude',
          baseURL: 'https://api.z.ai/api/anthropic',
          auth: {
            profiles: ['glm'],
            placeholderEnv: { ANTHROPIC_AUTH_TOKEN: 'broker-placeholder' },
          },
          env: { ANTHROPIC_DEFAULT_SONNET_MODEL: 'glm-4.6' },
        },
      },
      authProfiles,
      [CLAUDE_CONFIG_PLUGIN],
    ),
  ).toStrictEqual({
    agents: [
      {
        id: 'glm',
        kind: 'claude',
        label: 'glm',
        mark: 'g',
        bin: 'claude',
        args: [],
        baseURL: 'https://api.z.ai/api/anthropic',
        env: { ANTHROPIC_DEFAULT_SONNET_MODEL: 'glm-4.6' },
        auth: {
          profiles: ['glm'],
          placeholderEnv: { ANTHROPIC_AUTH_TOKEN: 'broker-placeholder' },
        },
      },
    ],
    errors: [],
  });
});

test('it keeps a gateway that holds a credential helper beside its auth', () => {
  const authProfiles = new Map<string, AuthProfile>([
    ['glm', buildMockAuthProfile({ name: 'glm', host: 'api.z.ai' })],
  ]);

  expect(
    collectAgents(
      {
        glm: {
          kind: 'claude',
          baseURL: 'https://api.z.ai/api/anthropic',
          apiKeyHelper: '~/.local/bin/glm-key',
          auth: {
            profiles: ['glm'],
            placeholderEnv: { ANTHROPIC_AUTH_TOKEN: 'broker-placeholder' },
          },
        },
      },
      authProfiles,
      [CLAUDE_CONFIG_PLUGIN],
    ),
  ).toStrictEqual({
    agents: [
      {
        id: 'glm',
        kind: 'claude',
        label: 'glm',
        mark: 'g',
        bin: 'claude',
        args: [],
        baseURL: 'https://api.z.ai/api/anthropic',
        apiKeyHelper: '~/.local/bin/glm-key',
        env: {},
        auth: {
          profiles: ['glm'],
          placeholderEnv: { ANTHROPIC_AUTH_TOKEN: 'broker-placeholder' },
        },
      },
    ],
    errors: [],
  });
});

test('it keeps a gateway whose auth selects a github profile beside the profile for its base URL host', () => {
  const authProfiles = new Map<string, AuthProfile>([
    ['glm', buildMockAuthProfile({ name: 'glm', host: 'api.z.ai' })],
    ['github', buildMockAuthProfile({ kind: 'github', name: 'github' })],
  ]);

  expect(
    collectAgents(
      {
        glm: {
          kind: 'claude',
          baseURL: 'https://api.z.ai/api/anthropic',
          auth: {
            profiles: ['glm', 'github'],
            placeholderEnv: { ANTHROPIC_AUTH_TOKEN: 'broker-placeholder' },
          },
        },
      },
      authProfiles,
      [CLAUDE_CONFIG_PLUGIN],
    ),
  ).toStrictEqual({
    agents: [
      {
        id: 'glm',
        kind: 'claude',
        label: 'glm',
        mark: 'g',
        bin: 'claude',
        args: [],
        baseURL: 'https://api.z.ai/api/anthropic',
        env: {},
        auth: {
          profiles: ['glm', 'github'],
          placeholderEnv: { ANTHROPIC_AUTH_TOKEN: 'broker-placeholder' },
        },
      },
    ],
    errors: [],
  });
});

test('it keeps a proxy variable in the env of a gateway without auth', () => {
  expect(
    collectAgents(
      {
        zai: {
          kind: 'claude',
          baseURL: 'https://api.z.ai/api/anthropic',
          env: { HTTPS_PROXY: 'http://proxy:3128' },
        },
      },
      new Map(),
      [CLAUDE_CONFIG_PLUGIN],
    ),
  ).toStrictEqual({
    agents: [
      {
        id: 'zai',
        kind: 'claude',
        label: 'zai',
        mark: 'z',
        bin: 'claude',
        args: [],
        baseURL: 'https://api.z.ai/api/anthropic',
        env: { HTTPS_PROXY: 'http://proxy:3128' },
      },
    ],
    errors: [],
  });
});

test.each([
  [
    { baseURL: 'http://api.z.ai/api/anthropic' },
    'agents.glm: baseURL must be an https URL with no port or user info',
  ],
  [
    { baseURL: 'https://api.z.ai:8443/' },
    'agents.glm: baseURL must be an https URL with no port or user info',
  ],
  [{ baseURL: 'not a url' }, 'agents.glm: baseURL must be an https URL with no port or user info'],
  [
    { baseURL: 'https://other.example.com/anthropic' },
    'agents.glm: baseURL host other.example.com is not a host of the selected profiles (api.z.ai)',
  ],
  [{ env: { HTTPS_PROXY: 'http://proxy:3128' } }, 'agents.glm: env must not set HTTPS_PROXY'],
  [{ env: { https_proxy: 'http://proxy:3128' } }, 'agents.glm: env must not set https_proxy'],
  [{ env: { NO_PROXY: 'api.z.ai' } }, 'agents.glm: env must not set NO_PROXY'],
  [{ env: { NODE_USE_ENV_PROXY: '1' } }, 'agents.glm: env must not set NODE_USE_ENV_PROXY'],
  [{ env: { SSL_CERT_FILE: '/tmp/ca.pem' } }, 'agents.glm: env must not set SSL_CERT_FILE'],
  [
    { env: { NODE_EXTRA_CA_CERTS: '/tmp/ca.pem' } },
    'agents.glm: env must not set NODE_EXTRA_CA_CERTS',
  ],
  [{ env: { GIT_SSL_CAINFO: '/tmp/ca.pem' } }, 'agents.glm: env must not set GIT_SSL_CAINFO'],
  [
    { env: { REQUESTS_CA_BUNDLE: '/tmp/ca.pem' } },
    'agents.glm: env must not set REQUESTS_CA_BUNDLE',
  ],
  [{ env: { CURL_CA_BUNDLE: '/tmp/ca.pem' } }, 'agents.glm: env must not set CURL_CA_BUNDLE'],
  [
    { settings: { env: { SSL_CERT_FILE: '/tmp/ca.pem' } } },
    'agents.glm: settings.env must not set SSL_CERT_FILE',
  ],
  [{ env: { ANTHROPIC_API_KEY: 'sk-real' } }, 'agents.glm: env must not set ANTHROPIC_API_KEY'],
  [
    { env: { ANTHROPIC_BASE_URL: 'https://other.example.com' } },
    'agents.glm: env must not set ANTHROPIC_BASE_URL',
  ],
  [
    { settings: { env: { ANTHROPIC_API_KEY: 'sk-real' } } },
    'agents.glm: settings.env must not set ANTHROPIC_API_KEY',
  ],
  [
    { settings: { apiKeyHelper: '~/.local/bin/glm-key' } },
    'agents.glm: settings.apiKeyHelper cannot be set together with auth; apiKeyHelper holds the credential helper of a launch without the broker',
  ],
])('it refuses a gateway with auth and %p', (override, error) => {
  const authProfiles = new Map<string, AuthProfile>([
    ['glm', buildMockAuthProfile({ name: 'glm', host: 'api.z.ai' })],
  ]);

  expect(
    collectAgents(
      {
        glm: {
          kind: 'claude',
          baseURL: 'https://api.z.ai/api/anthropic',
          auth: {
            profiles: ['glm'],
            placeholderEnv: { ANTHROPIC_AUTH_TOKEN: 'broker-placeholder' },
          },
          ...override,
        },
      },
      authProfiles,
      [CLAUDE_CONFIG_PLUGIN],
    ),
  ).toStrictEqual({ agents: [], errors: [error] });
});

test('it refuses a gateway with auth and no placeholder whose env sets ANTHROPIC_AUTH_TOKEN', () => {
  const authProfiles = new Map<string, AuthProfile>([
    ['glm', buildMockAuthProfile({ name: 'glm', host: 'api.z.ai' })],
  ]);

  expect(
    collectAgents(
      {
        glm: {
          kind: 'claude',
          baseURL: 'https://api.z.ai/api/anthropic',
          auth: { profiles: ['glm'], placeholderEnv: {} },
          env: { ANTHROPIC_AUTH_TOKEN: 'sk-real' },
        },
      },
      authProfiles,
      [CLAUDE_CONFIG_PLUGIN],
    ),
  ).toStrictEqual({
    agents: [],
    errors: ['agents.glm: env must not set ANTHROPIC_AUTH_TOKEN'],
  });
});

test.each([
  [null, 'agents.glm: auth must be an object with a non-empty profiles array'],
  [{ profiles: [] }, 'agents.glm: auth must be an object with a non-empty profiles array'],
  [{ profiles: ['glm', 3] }, 'agents.glm: auth must be an object with a non-empty profiles array'],
  [
    { profiles: ['glm'], placeholderEnv: { ANTHROPIC_AUTH_TOKEN: 'sk-real' } },
    'agents.glm: placeholderEnv.ANTHROPIC_AUTH_TOKEN must be broker-placeholder',
  ],
  [
    { profiles: ['glm'], placeholderEnv: { HTTPS_PROXY: 'broker-placeholder' } },
    'agents.glm: placeholderEnv must not set HTTPS_PROXY',
  ],
  [
    { profiles: ['glm'], placeholderEnv: { ANTHROPIC_BASE_URL: 'broker-placeholder' } },
    'agents.glm: placeholderEnv must not set ANTHROPIC_BASE_URL',
  ],
  [
    { profiles: ['glm'], placeholderEnv: 'ANTHROPIC_AUTH_TOKEN' },
    'agents.glm: placeholderEnv must be an object of variable names',
  ],
  [
    { profiles: ['judge'], placeholderEnv: {} },
    'agents.glm: profile judge is selected, but authProfiles has no usable profile by that name',
  ],
])('it refuses a gateway whose auth is %p', (auth, error) => {
  const authProfiles = new Map<string, AuthProfile>([
    ['glm', buildMockAuthProfile({ name: 'glm', host: 'api.z.ai' })],
  ]);

  expect(
    collectAgents(
      { glm: { kind: 'claude', baseURL: 'https://api.z.ai/api/anthropic', auth } },
      authProfiles,
      [CLAUDE_CONFIG_PLUGIN],
    ),
  ).toStrictEqual({ agents: [], errors: [error] });
});

test('it refuses a placeholder variable that the gateway env also sets, since the env would win', () => {
  const authProfiles = new Map<string, AuthProfile>([
    ['glm', buildMockAuthProfile({ name: 'glm', host: 'api.z.ai' })],
  ]);

  expect(
    collectAgents(
      {
        glm: {
          kind: 'claude',
          baseURL: 'https://api.z.ai/api/anthropic',
          auth: { profiles: ['glm'], placeholderEnv: { GLM_TOKEN: 'broker-placeholder' } },
          settings: { env: { GLM_TOKEN: 'sk-real' } },
        },
      },
      authProfiles,
      [CLAUDE_CONFIG_PLUGIN],
    ),
  ).toStrictEqual({
    agents: [],
    errors: [
      'agents.glm: placeholderEnv.GLM_TOKEN is also set in settings.env, which would override it',
    ],
  });
});

test('it refuses a gateway whose profiles reach an undeclared dependency', () => {
  const authProfiles = new Map<string, AuthProfile>([
    ['glm', buildMockAuthProfile({ name: 'glm', host: 'api.z.ai', dependencies: ['judge'] })],
  ]);

  expect(
    collectAgents(
      {
        glm: {
          kind: 'claude',
          baseURL: 'https://api.z.ai/api/anthropic',
          auth: { profiles: ['glm'], placeholderEnv: {} },
        },
      },
      authProfiles,
      [CLAUDE_CONFIG_PLUGIN],
    ),
  ).toStrictEqual({
    agents: [],
    errors: [
      'agents.glm: profile glm depends on judge, but authProfiles has no usable profile by that name',
    ],
  });
});

test('it refuses a gateway whose profiles collide on one host after their dependencies expand', () => {
  const authProfiles = new Map<string, AuthProfile>([
    ['glm', buildMockAuthProfile({ name: 'glm', host: 'api.z.ai', dependencies: ['judge'] })],
    ['judge', buildMockAuthProfile({ name: 'judge', host: 'api.z.ai' })],
  ]);

  expect(
    collectAgents(
      {
        glm: {
          kind: 'claude',
          baseURL: 'https://api.z.ai/api/anthropic',
          auth: { profiles: ['glm'], placeholderEnv: {} },
        },
      },
      authProfiles,
      [CLAUDE_CONFIG_PLUGIN],
    ),
  ).toStrictEqual({
    agents: [],
    errors: ['agents.glm: profiles glm and judge both send a credential to api.z.ai'],
  });
});
