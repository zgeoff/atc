import { expect, test } from 'bun:test';
import { findHostPathSpawnRefusal } from './find-host-path-spawn-refusal';

test.each([
  {
    label: 'a skill outside its skillsRoots',
    hasSkillsOutsideRoots: true,
    hasPathWorkspace: false,
    message: /takes only skills inside that target's skillsRoots/u,
  },
  {
    label: 'a path workspace',
    hasSkillsOutsideRoots: false,
    hasPathWorkspace: true,
    message: /takes no path workspace/u,
  },
])('it refuses a spawn on a remote target that names $label', (row) => {
  expect(
    findHostPathSpawnRefusal({
      remote: true,
      hasSkillsOutsideRoots: row.hasSkillsOutsideRoots,
      hasPathWorkspace: row.hasPathWorkspace,
    }),
  ).toMatch(row.message);
});

test.each([
  {
    label: 'a remote target that names no other host path',
    remote: true,
    hasSkillsOutsideRoots: false,
    hasPathWorkspace: false,
  },
  {
    label: 'a target on the daemon machine that names both',
    remote: false,
    hasSkillsOutsideRoots: true,
    hasPathWorkspace: true,
  },
])('it allows a spawn on $label', (row) => {
  expect(findHostPathSpawnRefusal(row)).toBeNull();
});
