import { expect, test } from 'bun:test';
import { parseGitHubRepo } from './parse-github-repo';

test.each([
  ['gizmo-co/gadgets', { owner: 'gizmo-co', name: 'gadgets' }],
  ['acme/widgets.js', { owner: 'acme', name: 'widgets.js' }],
  ['Acme/Widgets', { owner: 'acme', name: 'Widgets' }],
  ['octo_shortcode/widgets', { owner: 'octo_shortcode', name: 'widgets' }],
])('it splits %s into its owner and name', (repo, parsed) => {
  expect(parseGitHubRepo(repo)).toStrictEqual(parsed);
});

test.each([
  ['widgets'],
  ['/widgets'],
  ['acme/'],
  ['acme/widgets/extra'],
  ['acme/wid gets'],
  [''],
  ['acme.tools/widgets'],
  ['acme-/widgets'],
  ['acme--co/widgets'],
  ['-acme/widgets'],
  [`${'a'.repeat(40)}/widgets`],
  [`acme/${'w'.repeat(101)}`],
])('it parses no repo from %p', (repo) => {
  expect(parseGitHubRepo(repo)).toBeNull();
});
