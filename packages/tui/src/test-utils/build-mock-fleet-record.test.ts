import { expect, test } from 'bun:test';
import { buildMockFleetRecord } from './build-mock-fleet-record';

test('it builds a working record with the id and message it is given', () => {
  expect(buildMockFleetRecord('a/b', 'hi')).toStrictEqual({
    id: 'a/b',
    state: 'working',
    kind: null,
    progress: null,
    title: null,
    message: 'hi',
  });
});
