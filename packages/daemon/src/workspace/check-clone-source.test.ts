import { expect, test } from 'bun:test';
import { checkCloneSource } from './check-clone-source';

test('it accepts a source for a branch ref and returns the scheme of its URL', () => {
  const answer = {
    ok: true as const,
    url: 'git://mirror.test:9418/x.git',
    sha: 'a'.repeat(40),
    branch: 'main',
  };

  expect(checkCloneSource({ url: 'https://example.test/x', ref: 'main' }, answer)).toStrictEqual({
    ok: true,
    source: answer,
    scheme: 'git',
  });
});

test('it accepts a source that holds the commit ID the ref names, with no branch', () => {
  const answer = {
    ok: true as const,
    url: 'http://mirror.test/x.git',
    sha: 'a'.repeat(40),
    branch: null,
  };

  expect(
    checkCloneSource({ url: 'https://example.test/x', ref: 'a'.repeat(40) }, answer),
  ).toStrictEqual({ ok: true, source: answer, scheme: 'http' });
});

test('it accepts a source that holds the pinned commit', () => {
  const answer = {
    ok: true as const,
    url: 'https://mirror.test/x.git',
    sha: 'a'.repeat(40),
    branch: null,
  };

  expect(
    checkCloneSource({ url: 'https://example.test/x', ref: 'main', sha: 'a'.repeat(40) }, answer),
  ).toStrictEqual({ ok: true, source: answer, scheme: 'https' });
});

test.each([
  ['a branch named @', '@'],
  ['a branch with a nonbreaking space', 'a\u00A0b'],
  ['a branch whose last component is HEAD', 'x/HEAD'],
  ['a branch with a dot inside a component', 'v1.2'],
])('it accepts a source with %s', (_name, branch) => {
  const answer = {
    ok: true as const,
    url: 'https://mirror.test/x.git',
    sha: 'a'.repeat(40),
    branch,
  };

  expect(checkCloneSource({ url: 'https://example.test/x', ref: 'main' }, answer)).toStrictEqual({
    ok: true,
    source: answer,
    scheme: 'https',
  });
});

test.each([
  ['a commit that is not a full ID', { sha: 'abc123' }, {}],
  ['a commit other than the one the ref names', { sha: 'b'.repeat(40) }, { ref: 'a'.repeat(40) }],
  ['a commit other than the pinned one', { sha: 'b'.repeat(40) }, { sha: 'a'.repeat(40) }],
  ['a branch for a ref that is a commit ID', { branch: 'main' }, { ref: 'a'.repeat(40) }],
  ['a branch with a refs/ prefix', { branch: 'refs/heads/main' }, {}],
  ['an empty branch', { branch: '' }, {}],
  ['a branch that starts with a dash', { branch: '-x' }, {}],
  ['a branch with a space', { branch: 'a b' }, {}],
  ['a branch with a double dot', { branch: 'a..b' }, {}],
  ['a branch that ends in .lock', { branch: 'a.lock' }, {}],
  ['a branch with a control character', { branch: 'a\u0007b' }, {}],
  ['the branch HEAD', { branch: 'HEAD' }, {}],
  ['an ssh URL', { url: 'ssh://mirror.test/x.git' }, {}],
  ['a file URL', { url: 'file:///srv/x.git' }, {}],
  ['a path in place of a URL', { url: '/srv/x.git' }, {}],
  ['a user name in the URL', { url: 'https://ada@mirror.test/x.git' }, {}],
  ['a password in the URL', { url: 'https://:pw@mirror.test/x.git' }, {}],
  ['a query in the URL', { url: 'https://mirror.test/x.git?a=b' }, {}],
  ['a fragment in the URL', { url: 'https://mirror.test/x.git#a' }, {}],
  ['an empty query in the URL', { url: 'https://mirror.test/x.git?' }, {}],
  ['an empty fragment in the URL', { url: 'https://mirror.test/x.git#' }, {}],
  ['a backslash before the user name', { url: String.raw`https://\ada:pw@mirror.test/x.git` }, {}],
  ['a backslash in the path', { url: String.raw`https://mirror.test/x\y.git` }, {}],
  ['a scheme with no slashes', { url: 'https:mirror.test/x' }, {}],
  ['an @ in the host part', { url: 'https://mirror.test@other.test/x.git' }, {}],
  ['a space in the URL', { url: 'https://mirror.test/x y.git' }, {}],
  ['no host', { url: 'https:///x.git' }, {}],
])('it refuses a source with %s', (_name, answerChange, requestChange) => {
  const answer = {
    ok: true as const,
    url: 'https://mirror.test/x.git',
    sha: 'a'.repeat(40),
    branch: 'main',
    ...answerChange,
  };

  expect(
    checkCloneSource({ url: 'https://example.test/x', ref: 'main', ...requestChange }, answer),
  ).toMatchObject({ ok: false });
});
