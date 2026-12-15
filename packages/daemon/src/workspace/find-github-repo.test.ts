import { expect, test } from 'bun:test';
import { findGitHubRepo } from './find-github-repo';

test.each([
  ['https://github.com/acme/widgets.git', 'acme/widgets'],
  ['https://github.com/acme/widgets', 'acme/widgets'],
  ['https://github.com/acme/widgets/', 'acme/widgets'],
  ['https://token@github.com/acme/widgets.git', 'acme/widgets'],
  ['git@github.com:acme/widgets.git', 'acme/widgets'],
  ['github.com:acme/widgets.git', 'acme/widgets'],
  ['ssh://git@github.com/acme/widgets.git', 'acme/widgets'],
  ['acme/widgets', 'acme/widgets'],
  ['https://github.com/acme/widgets.js.git', 'acme/widgets.js'],
  ['https://github.com/acme/widgets.git\n', 'acme/widgets'],
])('it names the repo of %s', (url, repo) => {
  expect(findGitHubRepo(url)).toBe(repo);
});

test.each([
  ['https://gitlab.com/acme/widgets.git'],
  ['git@gitlab.com:acme/widgets.git'],
  ['https://github.com/acme'],
  ['https://github.com/acme/widgets/tree/main'],
  ['/srv/git/widgets.git'],
  ['origin'],
])('it names no GitHub repo for %s', (url) => {
  expect(findGitHubRepo(url)).toBeNull();
});
