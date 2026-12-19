import { expect, test } from 'bun:test';
import { parseGitHubRepo } from './parse-github-repo';

test.each([
  ['sursatech/bun-pty', { owner: 'sursatech', name: 'bun-pty' }],
  ['acme/widgets.js', { owner: 'acme', name: 'widgets.js' }],
])('it splits %s into its owner and name', (repo, parsed) => {
  expect(parseGitHubRepo(repo)).toStrictEqual(parsed);
});

test.each([['widgets'], ['/widgets'], ['acme/'], ['acme/widgets/extra'], ['acme/wid gets'], ['']])(
  'it parses no repo from %p',
  (repo) => {
    expect(parseGitHubRepo(repo)).toBeNull();
  },
);
