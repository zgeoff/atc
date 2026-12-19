import { expect, test } from 'bun:test';
import { isSameHostRepo } from './is-same-host-repo';

test.each([
  ['repo', 'acme/widgets', 'acme/widgets', true],
  ['repo', 'acme/widgets', 'acme/gadgets', false],
  ['repo', 'acme/widgets', 'gizmo-co/widgets', false],
  ['repo', null, null, true],
  ['owner', 'acme/widgets', 'acme/gadgets', true],
  ['owner', 'acme/widgets', 'gizmo-co/widgets', false],
  ['owner', 'acme/widgets', null, false],
  ['owner', null, null, true],
  ['owner', 'Acme/widgets', 'acme/gadgets', true],
  [null, 'acme/widgets', 'gizmo-co/gadgets', true],
] as const)(
  'it says a binding taking %p of host repo %p shares it with repo %p: %p',
  (takesHostRepo, hostRepo, repo, isSame) => {
    expect(isSameHostRepo(takesHostRepo, hostRepo, repo)).toStrictEqual(isSame);
  },
);
