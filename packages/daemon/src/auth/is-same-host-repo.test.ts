import { expect, test } from 'bun:test';
import { isSameHostRepo } from './is-same-host-repo';

test.each([
  ['repo', 'acme/widgets', 'acme/widgets', true],
  ['repo', 'acme/widgets', 'acme/gadgets', false],
  ['repo', 'acme/widgets', 'sursatech/widgets', false],
  ['repo', null, null, true],
  ['owner', 'acme/widgets', 'acme/gadgets', true],
  ['owner', 'acme/widgets', 'sursatech/widgets', false],
  ['owner', 'acme/widgets', null, false],
  ['owner', null, null, true],
  [null, 'acme/widgets', 'sursatech/gadgets', true],
] as const)(
  'it says a binding taking %p of host repo %p shares it with repo %p: %p',
  (takesHostRepo, hostRepo, repo, isSame) => {
    expect(isSameHostRepo(takesHostRepo, hostRepo, repo)).toBe(isSame);
  },
);
