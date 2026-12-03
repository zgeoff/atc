import { expect, test } from 'bun:test';
import { buildStatusRecord } from './build-status-record';

test('it builds the root record of a working program', () => {
  expect(buildStatusRecord()).toStrictEqual({
    state: 'working',
    id: '',
    kind: null,
    progress: null,
    app: null,
    title: null,
    message: null,
  });
});

test('it takes an override for a field', () => {
  expect(buildStatusRecord({ state: 'done', id: 'shell' })).toMatchObject({
    state: 'done',
    id: 'shell',
  });
});
