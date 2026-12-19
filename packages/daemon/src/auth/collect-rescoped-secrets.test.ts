import { expect, test } from 'bun:test';
import { collectRescopedSecrets } from './collect-rescoped-secrets';

test.each([
  ['the same repos', { owner: 'acme', repositories: ['widgets'] }, ['widgets'], []],
  ['every repo for one repo', { owner: 'acme', repositories: 'all' }, ['widgets'], ['gh-build']],
  ['one repo for every repo', { owner: 'acme', repositories: ['widgets'] }, 'all', ['gh-build']],
  ['another repo', { owner: 'acme', repositories: ['gears'] }, ['widgets'], ['gh-build']],
  [
    'the same-named repo of another owner',
    { owner: 'sursatech', repositories: ['widgets'] },
    ['widgets'],
    ['gh-build'],
  ],
] as const)('it names a held github-app grant under %s', (_label, held, bound, expected) => {
  const rescoped = collectRescopedSecrets(
    [
      {
        secret: 'gh-build',
        kind: 'github-app',
        rules: [],
        scope: { kind: 'github-app', owner: 'acme', repositories: bound },
      },
    ],
    [
      {
        secret: 'gh-build',
        scope: { kind: 'github-app', ...held },
        filter: null,
      },
    ],
  );

  expect(rescoped).toStrictEqual([...expected]);
});

test('it names no secret the binding grants without a scope or the host does not hold', () => {
  const rescoped = collectRescopedSecrets(
    [
      { secret: 'glm', kind: 'custom', rules: [] },
      {
        secret: 'gh-build',
        kind: 'github-app',
        rules: [],
        scope: { kind: 'github-app', owner: 'acme', repositories: ['widgets'] },
      },
    ],
    [{ secret: 'glm', scope: null, filter: null }],
  );

  expect(rescoped).toStrictEqual([]);
});
