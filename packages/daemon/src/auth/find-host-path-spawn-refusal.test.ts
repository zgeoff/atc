import { expect, test } from 'bun:test';
import { findHostPathSpawnRefusal } from './find-host-path-spawn-refusal';

test('it refuses a spawn on a remote target that names a path workspace', () => {
  expect(findHostPathSpawnRefusal({ remote: true, hasPathWorkspace: true })).toMatch(
    /takes no path workspace/u,
  );
});

test.each([
  { label: 'a remote target that names no path workspace', remote: true, hasPathWorkspace: false },
  {
    label: 'a target on the daemon machine that names a path workspace',
    remote: false,
    hasPathWorkspace: true,
  },
])('it allows a spawn on $label', (row) => {
  expect(findHostPathSpawnRefusal(row)).toBeNull();
});
