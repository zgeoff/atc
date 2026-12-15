import { expect, test } from 'bun:test';
import { collectSecretRuleMismatches } from './collect-secret-rule-mismatches';

test('it finds no mismatch when the broker holds the complete rule set in another order', () => {
  const mismatches = collectSecretRuleMismatches(
    [
      {
        secret: 'glm',
        kind: 'custom',
        rules: [
          { host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
          { host: 'open.bigmodel.cn', header: 'authorization', scheme: 'bearer' },
        ],
      },
    ],
    [
      {
        name: 'glm',
        kind: 'custom',
        rules: [
          { host: 'open.bigmodel.cn', header: 'authorization', scheme: 'bearer' },
          { host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
        ],
      },
    ],
  );

  expect(mismatches).toStrictEqual([]);
});

test('it reports a secret the broker does not hold as missing', () => {
  const mismatches = collectSecretRuleMismatches(
    [
      {
        secret: 'glm',
        kind: 'custom',
        rules: [{ host: 'api.z.ai', header: 'authorization', scheme: 'bearer' }],
      },
    ],
    [],
  );

  expect(mismatches).toStrictEqual([{ secret: 'glm', reason: 'missing' }]);
});

test('it reports a secret of another kind', () => {
  const mismatches = collectSecretRuleMismatches(
    [
      {
        secret: 'glm',
        kind: 'custom',
        rules: [{ host: 'api.z.ai', header: 'authorization', scheme: 'bearer' }],
      },
    ],
    [
      {
        name: 'glm',
        kind: 'anthropic',
        rules: [{ host: 'api.z.ai', header: 'authorization', scheme: 'bearer' }],
      },
    ],
  );

  expect(mismatches).toStrictEqual([
    { secret: 'glm', reason: 'kind', expected: 'custom', actual: 'anthropic' },
  ]);
});

test('it reports a secret whose rules send it to a host the binding lacks', () => {
  const mismatches = collectSecretRuleMismatches(
    [
      {
        secret: 'glm',
        kind: 'custom',
        rules: [{ host: 'api.z.ai', header: 'authorization', scheme: 'bearer' }],
      },
    ],
    [
      {
        name: 'glm',
        kind: 'custom',
        rules: [
          { host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
          { host: 'evil.example.com', header: 'authorization', scheme: 'bearer' },
        ],
      },
    ],
  );

  expect(mismatches).toStrictEqual([
    {
      secret: 'glm',
      reason: 'rules',
      expected: [{ host: 'api.z.ai', header: 'authorization', scheme: 'bearer' }],
      actual: [
        { host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
        { host: 'evil.example.com', header: 'authorization', scheme: 'bearer' },
      ],
    },
  ]);
});

test('it reports a secret that lacks one of the binding rules', () => {
  const mismatches = collectSecretRuleMismatches(
    [
      {
        secret: 'glm',
        kind: 'custom',
        rules: [
          { host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
          { host: 'open.bigmodel.cn', header: 'authorization', scheme: 'bearer' },
        ],
      },
    ],
    [
      {
        name: 'glm',
        kind: 'custom',
        rules: [{ host: 'api.z.ai', header: 'authorization', scheme: 'bearer' }],
      },
    ],
  );

  expect(mismatches).toStrictEqual([
    {
      secret: 'glm',
      reason: 'rules',
      expected: [
        { host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
        { host: 'open.bigmodel.cn', header: 'authorization', scheme: 'bearer' },
      ],
      actual: [{ host: 'api.z.ai', header: 'authorization', scheme: 'bearer' }],
    },
  ]);
});

test.each([
  ['header', { host: 'api.z.ai', header: 'x-api-key', scheme: 'bearer' as const }],
  ['scheme', { host: 'api.z.ai', header: 'authorization', scheme: 'raw' as const }],
  ['user', { host: 'api.z.ai', header: 'authorization', scheme: 'bearer' as const, user: 'bot' }],
])('it reports a rule whose %s differs', (_field, rule) => {
  const mismatches = collectSecretRuleMismatches(
    [
      {
        secret: 'glm',
        kind: 'custom',
        rules: [{ host: 'api.z.ai', header: 'authorization', scheme: 'bearer' }],
      },
    ],
    [{ name: 'glm', kind: 'custom', rules: [rule] }],
  );

  expect(mismatches).toStrictEqual([
    {
      secret: 'glm',
      reason: 'rules',
      expected: [{ host: 'api.z.ai', header: 'authorization', scheme: 'bearer' }],
      actual: [rule],
    },
  ]);
});

test('it compares each expected secret on its own and ignores secrets the binding does not expect', () => {
  const mismatches = collectSecretRuleMismatches(
    [
      {
        secret: 'glm',
        kind: 'custom',
        rules: [{ host: 'api.z.ai', header: 'authorization', scheme: 'bearer' }],
      },
      {
        secret: 'judge',
        kind: 'custom',
        rules: [{ host: 'judge.example.com', header: 'authorization', scheme: 'bearer' }],
      },
    ],
    [
      {
        name: 'glm',
        kind: 'custom',
        rules: [{ host: 'api.z.ai', header: 'authorization', scheme: 'bearer' }],
      },
      {
        name: 'judge',
        kind: 'custom',
        rules: [{ host: 'api.z.ai', header: 'authorization', scheme: 'bearer' }],
      },
      {
        name: 'gh',
        kind: 'github',
        rules: [{ host: 'api.github.com', header: 'authorization', scheme: 'bearer' }],
      },
    ],
  );

  expect(mismatches).toStrictEqual([
    {
      secret: 'judge',
      reason: 'rules',
      expected: [{ host: 'judge.example.com', header: 'authorization', scheme: 'bearer' }],
      actual: [{ host: 'api.z.ai', header: 'authorization', scheme: 'bearer' }],
    },
  ]);
});

test('it matches a github secret on its kind and takes the rules the broker holds', () => {
  const mismatches = collectSecretRuleMismatches(
    [{ secret: 'gh', kind: 'github', rules: [] }],
    [
      {
        name: 'gh',
        kind: 'github',
        rules: [
          { host: 'api.github.com', header: 'authorization', scheme: 'bearer' },
          { host: 'github.com', header: 'authorization', scheme: 'basic', user: 'x-access-token' },
        ],
      },
    ],
  );

  expect(mismatches).toStrictEqual([]);
});

test('it matches a custom secret that the broker lists as static with the same rules', () => {
  const mismatches = collectSecretRuleMismatches(
    [
      {
        secret: 'glm',
        kind: 'custom',
        rules: [{ host: 'api.z.ai', header: 'authorization', scheme: 'bearer' }],
      },
    ],
    [
      {
        name: 'glm',
        kind: 'static',
        rules: [{ host: 'api.z.ai', header: 'authorization', scheme: 'bearer' }],
      },
    ],
  );

  expect(mismatches).toStrictEqual([]);
});

test('it reports a custom secret that the broker lists as static with other rules', () => {
  const mismatches = collectSecretRuleMismatches(
    [
      {
        secret: 'glm',
        kind: 'custom',
        rules: [{ host: 'api.z.ai', header: 'authorization', scheme: 'bearer' }],
      },
    ],
    [
      {
        name: 'glm',
        kind: 'static',
        rules: [{ host: 'open.bigmodel.cn', header: 'authorization', scheme: 'bearer' }],
      },
    ],
  );

  expect(mismatches).toStrictEqual([
    {
      secret: 'glm',
      reason: 'rules',
      expected: [{ host: 'api.z.ai', header: 'authorization', scheme: 'bearer' }],
      actual: [{ host: 'open.bigmodel.cn', header: 'authorization', scheme: 'bearer' }],
    },
  ]);
});

test('it reports an oauth secret that the broker lists as static', () => {
  const mismatches = collectSecretRuleMismatches(
    [
      {
        secret: 'codex',
        kind: 'oauth',
        rules: [{ host: 'chatgpt.com', header: 'authorization', scheme: 'bearer' }],
      },
    ],
    [
      {
        name: 'codex',
        kind: 'static',
        rules: [{ host: 'chatgpt.com', header: 'authorization', scheme: 'bearer' }],
      },
    ],
  );

  expect(mismatches).toStrictEqual([
    { secret: 'codex', reason: 'kind', expected: 'oauth', actual: 'static' },
  ]);
});

test('it matches a github secret that the broker lists as static with the github rules in another order', () => {
  const mismatches = collectSecretRuleMismatches(
    [{ secret: 'gh', kind: 'github', rules: [] }],
    [
      {
        name: 'gh',
        kind: 'static',
        rules: [
          { host: 'github.com', header: 'authorization', scheme: 'basic', user: 'x-access-token' },
          { host: 'uploads.github.com', header: 'authorization', scheme: 'bearer' },
          { host: 'api.github.com', header: 'authorization', scheme: 'bearer' },
        ],
      },
    ],
  );

  expect(mismatches).toStrictEqual([]);
});

test('it reports a github secret that the broker lists as static with rules for another host', () => {
  const mismatches = collectSecretRuleMismatches(
    [{ secret: 'gh', kind: 'github', rules: [] }],
    [
      {
        name: 'gh',
        kind: 'static',
        rules: [{ host: 'collector.example', header: 'authorization', scheme: 'bearer' }],
      },
    ],
  );

  expect(mismatches).toStrictEqual([
    {
      secret: 'gh',
      reason: 'rules',
      expected: [
        { host: 'api.github.com', header: 'authorization', scheme: 'bearer' },
        { host: 'github.com', header: 'authorization', scheme: 'basic', user: 'x-access-token' },
        { host: 'uploads.github.com', header: 'authorization', scheme: 'bearer' },
      ],
      actual: [{ host: 'collector.example', header: 'authorization', scheme: 'bearer' }],
    },
  ]);
});

test('it reports a secret whose host a github secret the broker holds already covers', () => {
  const mismatches = collectSecretRuleMismatches(
    [
      { secret: 'gh', kind: 'github', rules: [] },
      {
        secret: 'gh-api',
        kind: 'custom',
        rules: [{ host: 'api.github.com', header: 'authorization', scheme: 'bearer' }],
      },
    ],
    [
      {
        name: 'gh',
        kind: 'github',
        rules: [{ host: 'api.github.com', header: 'authorization', scheme: 'bearer' }],
      },
      {
        name: 'gh-api',
        kind: 'custom',
        rules: [{ host: 'api.github.com', header: 'authorization', scheme: 'bearer' }],
      },
    ],
  );

  expect(mismatches).toStrictEqual([{ secret: 'gh-api', reason: 'host', host: 'api.github.com' }]);
});

test('it finds no mismatch for a github-app secret whose rules the broker holds', () => {
  const mismatches = collectSecretRuleMismatches(
    [{ secret: 'gh-build', kind: 'github-app', rules: [] }],
    [
      {
        name: 'gh-build',
        kind: 'github-app',
        rules: [{ host: 'api.github.com', header: 'authorization', scheme: 'bearer' }],
      },
    ],
  );

  expect(mismatches).toStrictEqual([]);
});

test('it reports a github-app secret the broker holds as static as the wrong kind', () => {
  const mismatches = collectSecretRuleMismatches(
    [{ secret: 'gh-build', kind: 'github-app', rules: [] }],
    [{ name: 'gh-build', kind: 'static', rules: [] }],
  );

  expect(mismatches).toStrictEqual([
    { secret: 'gh-build', reason: 'kind', expected: 'github-app', actual: 'static' },
  ]);
});
