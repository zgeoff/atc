import { expect, test } from 'bun:test';
import { collectRescopedSecrets } from './collect-rescoped-secrets';

test.each([
  ['the same repos', ['widgets'], ['widgets'], []],
  ['every repo for one repo', 'all', ['widgets'], ['gh-build']],
  ['one repo for every repo', ['widgets'], 'all', ['gh-build']],
  ['another repo', ['gears'], ['widgets'], ['gh-build']],
] as const)('it names a held github-app grant under %s', (_label, held, bound, expected) => {
  const rescoped = collectRescopedSecrets(
    [
      {
        secret: 'gh-build',
        kind: 'github-app',
        rules: [],
        scope: { kind: 'github-app', repositories: bound },
      },
    ],
    [
      {
        secret: 'gh-build',
        scope: { kind: 'github-app', repositories: held },
        isFiltered: false,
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
        scope: { kind: 'github-app', repositories: ['widgets'] },
      },
    ],
    [{ secret: 'glm', scope: null, isFiltered: false }],
  );

  expect(rescoped).toStrictEqual([]);
});
