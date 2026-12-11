import { expect, test } from 'bun:test';
import { buildPiPlaceholderEnv } from './build-pi-placeholder-env';

test.each([
  [
    'an Anthropic subscription',
    { host: 'api.anthropic.com', header: 'authorization', scheme: 'bearer' },
    { ANTHROPIC_OAUTH_TOKEN: 'sk-ant-oat01-broker-placeholder' },
  ],
  [
    'an Anthropic API key',
    { host: 'api.anthropic.com', header: 'x-api-key', scheme: 'raw' },
    { ANTHROPIC_API_KEY: 'broker-placeholder' },
  ],
  [
    'an OpenAI API key',
    { host: 'api.openai.com', header: 'authorization', scheme: 'bearer' },
    { OPENAI_API_KEY: 'broker-placeholder' },
  ],
  ['another host', { host: 'api.z.ai', header: 'authorization', scheme: 'bearer' }, {}],
] as const)('it sets the variable for %s profile', (_label, endpoint, env) => {
  const profile = {
    name: 'claude',
    secret: 'claude',
    kind: 'custom',
    env: {},
    dependencies: [],
    ...endpoint,
  } as const;

  expect(buildPiPlaceholderEnv([profile])).toStrictEqual(env);
});

test('it sets no variable for a GitHub profile', () => {
  const profile = {
    name: 'github',
    secret: 'github',
    kind: 'github',
    env: {},
    dependencies: [],
  } as const;

  expect(buildPiPlaceholderEnv([profile])).toStrictEqual({});
});
