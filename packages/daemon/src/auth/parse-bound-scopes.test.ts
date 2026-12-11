import { expect, test } from 'bun:test';
import { parseBoundScopes } from './parse-bound-scopes';

test('it reads the scope of each github-app secret a stored binding grants', () => {
  const scopes = parseBoundScopes(
    JSON.stringify({
      secrets: [
        { secret: 'glm', kind: 'custom', rules: [] },
        {
          secret: 'gh-build',
          kind: 'github-app',
          rules: [],
          scope: { kind: 'github-app', repositories: ['widgets'] },
        },
        {
          secret: 'gh-read',
          kind: 'github-app',
          rules: [],
          scope: { kind: 'github-app', repositories: 'all' },
        },
      ],
    }),
  );

  expect(scopes).toStrictEqual(
    new Map([
      ['gh-build', { kind: 'github-app', repositories: ['widgets'] }],
      ['gh-read', { kind: 'github-app', repositories: 'all' }],
    ]),
  );
});

test('it reads no scope from a stored binding without a secrets list', () => {
  expect(parseBoundScopes(JSON.stringify({ profiles: [] }))).toStrictEqual(new Map());
});
