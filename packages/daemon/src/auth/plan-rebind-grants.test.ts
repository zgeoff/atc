import { expect, test } from 'bun:test';
import { planRebindGrants } from './plan-rebind-grants';

test('it keeps a held grant whose scope the binding gives unchanged, with no filter', () => {
  const steps = planRebindGrants(
    [
      {
        secret: 'gh-build',
        kind: 'github-app',
        rules: [],
        scope: { kind: 'github-app', repositories: ['widgets'] },
      },
    ],
    [
      {
        secret: 'gh-build',
        scope: { kind: 'github-app', repositories: ['widgets'] },
        isFiltered: false,
      },
    ],
  );

  expect(steps).toStrictEqual([{ kind: 'keep', secret: 'gh-build' }]);
});

test.each([
  ['another repo', { kind: 'github-app', repositories: ['gadgets'] }, false],
  ['every repo', { kind: 'github-app', repositories: 'all' }, false],
  ['no scope', null, false],
  ['the same scope with a filter', { kind: 'github-app', repositories: ['widgets'] }, true],
] as const)(
  'it grants a scoped secret again when the host holds it with %s',
  (_label, scope, isFiltered) => {
    const secret = {
      secret: 'gh-build',
      kind: 'github-app',
      rules: [],
      scope: { kind: 'github-app', repositories: ['widgets'] },
    } as const;

    const steps = planRebindGrants([secret], [{ secret: 'gh-build', scope, isFiltered }]);

    expect(steps).toStrictEqual([{ kind: 'regrant', secret }]);
  },
);

test('it keeps a held grant of an unscoped secret, filter or not', () => {
  const steps = planRebindGrants(
    [{ secret: 'glm', kind: 'custom', rules: [] }],
    [{ secret: 'glm', scope: null, isFiltered: true }],
  );

  expect(steps).toStrictEqual([{ kind: 'keep', secret: 'glm' }]);
});

test('it grants a bound secret the host lacks and revokes a held one the binding drops', () => {
  const secret = {
    secret: 'gh-read',
    kind: 'github-app',
    rules: [],
    scope: { kind: 'github-app', repositories: 'all' },
  } as const;

  const steps = planRebindGrants([secret], [{ secret: 'glm', scope: null, isFiltered: false }]);

  expect(steps).toStrictEqual([
    { kind: 'grant', secret },
    { kind: 'revoke', secret: 'glm' },
  ]);
});
