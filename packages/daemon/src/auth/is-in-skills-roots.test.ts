import { expect, test } from 'bun:test';
import { isInSkillsRoots } from './is-in-skills-roots';

test.each([
  { label: 'a skill below a root', skill: '/srv/skills/a1/review', roots: ['/srv/skills'] },
  { label: 'every skill of a folder below a root', skill: '/srv/skills/*', roots: ['/srv/skills'] },
  { label: 'a root that is a skill folder', skill: '/srv/review', roots: ['/srv/review'] },
  { label: 'a skill below the second root', skill: '/opt/b/review', roots: ['/srv/a', '/opt/b'] },
  { label: 'any skill when the root is /', skill: '/srv/review', roots: ['/'] },
])('it takes $label', (row) => {
  expect(isInSkillsRoots(row.skill, row.roots)).toBeTrue();
});

test.each([
  { label: 'a skill when there is no root', skill: '/srv/skills/review', roots: [] },
  { label: 'a skill outside the roots', skill: '/etc/review', roots: ['/srv/skills'] },
  {
    label: 'a folder whose name starts with a root',
    skill: '/srv/skills-old/a',
    roots: ['/srv/skills'],
  },
  { label: "every skill of a root's parent", skill: '/srv/*', roots: ['/srv/skills'] },
])('it refuses $label', (row) => {
  expect(isInSkillsRoots(row.skill, row.roots)).toBeFalse();
});
