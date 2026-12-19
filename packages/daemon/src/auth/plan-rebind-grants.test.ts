import { expect, test } from 'bun:test';
import { planRebindGrants } from './plan-rebind-grants';

test('it keeps a held grant whose scope the binding gives unchanged, with no filter', () => {
  const steps = planRebindGrants(
    [
      {
        secret: 'gh-build',
        kind: 'github-app',
        rules: [],
        scope: { kind: 'github-app', owner: 'acme', repositories: ['widgets'] },
      },
    ],
    [
      {
        secret: 'gh-build',
        scope: { kind: 'github-app', owner: 'acme', repositories: ['widgets'] },
        filter: null,
      },
    ],
  );

  expect(steps).toStrictEqual([{ kind: 'keep', secret: 'gh-build' }]);
});

test.each([
  ['another repo', { kind: 'github-app', owner: 'acme', repositories: ['gadgets'] }, null],
  ['every repo', { kind: 'github-app', owner: 'acme', repositories: 'all' }, null],
  [
    'the same-named repo of another owner',
    { kind: 'github-app', owner: 'sursatech', repositories: ['widgets'] },
    null,
  ],
  ['no scope', null, null],
  [
    'the same scope with a filter',
    { kind: 'github-app', owner: 'acme', repositories: ['widgets'] },
    { methods: ['GET'] },
  ],
] as const)(
  'it grants a scoped secret again when the host holds it with %s, carrying the held grant',
  (_label, scope, filter) => {
    const secret = {
      secret: 'gh-build',
      kind: 'github-app',
      rules: [],
      scope: { kind: 'github-app', owner: 'acme', repositories: ['widgets'] },
    } as const;

    const steps = planRebindGrants([secret], [{ secret: 'gh-build', scope, filter }]);

    expect(steps).toStrictEqual([
      { kind: 'regrant', secret, held: { secret: 'gh-build', scope, filter } },
    ]);
  },
);

test('it keeps a held grant of an unscoped secret, filter or not', () => {
  const steps = planRebindGrants(
    [{ secret: 'glm', kind: 'custom', rules: [] }],
    [{ secret: 'glm', scope: null, filter: { methods: ['GET'] } }],
  );

  expect(steps).toStrictEqual([{ kind: 'keep', secret: 'glm' }]);
});

test('it grants a bound secret the host lacks and revokes a held one the binding drops', () => {
  const secret = {
    secret: 'gh-read',
    kind: 'github-app',
    rules: [],
    scope: { kind: 'github-app', owner: 'acme', repositories: 'all' },
  } as const;

  const steps = planRebindGrants([secret], [{ secret: 'glm', scope: null, filter: null }]);

  expect(steps).toStrictEqual([
    { kind: 'grant', secret },
    { kind: 'revoke', secret: 'glm' },
  ]);
});
