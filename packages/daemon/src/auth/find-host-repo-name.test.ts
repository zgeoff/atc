import { expect, test } from 'bun:test';
import { toSessionID } from '@atcx/contract';
import { findHostRepoName } from './find-host-repo-name';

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

  expect(findHostRepoName([host, child], child)).toBe('widgets');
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

  expect(findHostRepoName([child], child)).toBe('gadgets');
});

test('it names no repo for a host whose session has no workspace', () => {
  const host = { id: toSessionID('s1'), hostKey: toSessionID('s1') };

  expect(findHostRepoName([host], host)).toBeNull();
});
