import { expect, test } from 'bun:test';
import { buildMockTargetEntry } from './build-mock-target-entry';

test('it builds a local target entry', () => {
  expect(buildMockTargetEntry()).toMatchObject({ id: 'local', remote: false, available: true });
});

test('it applies overrides on top of the defaults', () => {
  expect(buildMockTargetEntry({ id: 'box', remote: true })).toMatchObject({
    id: 'box',
    remote: true,
  });
});
