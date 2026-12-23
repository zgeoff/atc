import { expect, test } from 'bun:test';
import { formatConfigConflict } from './format-config-conflict';

test.each([
  [['dirs'], 'also dirs, an old name for settings', 'then delete dirs'],
  [['dirs', 'gateways'], 'also dirs and gateways, old names for', 'then delete dirs and gateways'],
  [['a', 'b', 'c'], 'also a, b and c, old names for', 'then delete a, b and c'],
])('it names the old names %j and says to delete them', (names, named, advice) => {
  expect(formatConfigConflict(names, 'sources')).toIncludeMultiple([named, advice]);
});
