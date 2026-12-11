import { expect, test } from 'bun:test';
import { toSessionID } from '@atcx/contract';
import { findHostRepo } from './find-host-repo';

test('it names the repo of the session that readied the host, for a child on that host', () => {
  const host = {
    id: toSessionID('s1'),
    hostKey: toSessionID('s1'),
    workspace: {
      repoURL: 'https://github.com/acme/widgets.git',
      sha: 'a'.repeat(40),
      materializedAt: 1,
    },
  };

  const child = { id: toSessionID('s2'), hostKey: toSessionID('s1') };

  expect(findHostRepo([host, child], child)).toBe('acme/widgets');
});

test('it names the repo of the session asking when the host session is gone', () => {
  const child = {
    id: toSessionID('s2'),
    hostKey: toSessionID('s1'),
    workspace: {
      repoURL: 'git@github.com:acme/gadgets.git',
      sha: 'b'.repeat(40),
      materializedAt: 1,
    },
  };

  expect(findHostRepo([child], child)).toBe('acme/gadgets');
});

test('it names no repo for a host whose session has no workspace', () => {
  const host = { id: toSessionID('s1'), hostKey: toSessionID('s1') };

  expect(findHostRepo([host], host)).toBeNull();
});
