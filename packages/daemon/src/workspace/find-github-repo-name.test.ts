import { expect, test } from 'bun:test';
import { findGitHubRepoName } from './find-github-repo-name';

test.each([
  ['https://github.com/acme/widgets.git', 'widgets'],
  ['https://github.com/acme/widgets', 'widgets'],
  ['https://github.com/acme/widgets/', 'widgets'],
  ['git@github.com:acme/widgets.git', 'widgets'],
  ['ssh://git@github.com/acme/widgets.git', 'widgets'],
  ['acme/widgets', 'widgets'],
  ['https://github.com/acme/widgets.js.git', 'widgets.js'],
  ['https://github.com/acme/widgets.git\n', 'widgets'],
])('it names the repo of %s', (url, name) => {
  expect(findGitHubRepoName(url)).toBe(name);
});

test.each([
  ['https://gitlab.com/acme/widgets.git'],
  ['git@gitlab.com:acme/widgets.git'],
  ['https://github.com/acme'],
  ['https://github.com/acme/widgets/tree/main'],
  ['/srv/git/widgets.git'],
  ['origin'],
])('it names no GitHub repo for %s', (url) => {
  expect(findGitHubRepoName(url)).toBeNull();
});
