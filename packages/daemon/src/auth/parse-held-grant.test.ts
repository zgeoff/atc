import { expect, test } from 'bun:test';
import { parseHeldGrant } from './parse-held-grant';

test.each([
  [
    'a scope and a filter',
    '{"scope":{"kind":"github-app","owner":"acme","repositories":["widgets"]},"filter":{"methods":["GET"]}}',
    {
      scope: { kind: 'github-app', owner: 'acme', repositories: ['widgets'] },
      filter: { methods: ['GET'] },
    },
  ],
  ['no scope and no filter', '{"scope":null,"filter":null}', { scope: null, filter: null }],
  [
    'every repo',
    '{"scope":{"kind":"github-app","owner":"acme","repositories":"all"},"filter":null}',
    { scope: { kind: 'github-app', owner: 'acme', repositories: 'all' }, filter: null },
  ],
] as const)('it reads a held grant with %s', (_label, json, expected) => {
  expect(parseHeldGrant(json)).toStrictEqual(expected);
});

test.each([
  ['no record', undefined],
  ['a record of another shape', '{"scope":"widgets"}'],
  [
    'a scope that names no owner',
    '{"scope":{"kind":"github-app","repositories":["widgets"]},"filter":null}',
  ],
])('it reads %s as no held grant', (_label, json) => {
  expect(parseHeldGrant(json)).toBeNull();
});
