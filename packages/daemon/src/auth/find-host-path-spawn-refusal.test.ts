import { expect, test } from 'bun:test';
import { findHostPathSpawnRefusal } from './find-host-path-spawn-refusal';

test.each([
  { label: 'skills', hasSkills: true, hasPathWorkspace: false, message: /takes no skills/u },
  {
    label: 'a path workspace',
    hasSkills: false,
    hasPathWorkspace: true,
    message: /takes no path workspace/u,
  },
])('it refuses a spawn on a remote target that names $label', (row) => {
  expect(
    findHostPathSpawnRefusal({
      remote: true,
      hasSkills: row.hasSkills,
      hasPathWorkspace: row.hasPathWorkspace,
    }),
  ).toMatch(row.message);
});

test.each([
  {
    label: 'a remote target that names no host path',
    remote: true,
    hasSkills: false,
    hasPathWorkspace: false,
  },
  {
    label: 'a target on the daemon machine that names both',
    remote: false,
    hasSkills: true,
    hasPathWorkspace: true,
  },
])('it allows a spawn on $label', (row) => {
  expect(findHostPathSpawnRefusal(row)).toBeNull();
});
