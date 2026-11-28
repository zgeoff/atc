import { expect, test } from 'bun:test';
import { buildStatusRecord } from '../test-utils/build-status-record';
import { createStatusRecords } from './create-status-records';

test('it keeps the latest record for each id, whole', () => {
  const records = createStatusRecords();

  records.set(buildStatusRecord({ message: 'first', progress: 5 }));
  records.set(buildStatusRecord({ id: '', state: 'done' }));

  expect(records.findRoot()).toStrictEqual(buildStatusRecord({ id: '', state: 'done' }));
});

test('it gives the root as the record with no id and the rest as children', () => {
  const records = createStatusRecords();

  records.set(buildStatusRecord({ id: 'shell' }));
  records.set(buildStatusRecord());

  expect(records.collectChildren()).toStrictEqual([buildStatusRecord({ id: 'shell' })]);
});

test('it clears an id with the records under it', () => {
  const records = createStatusRecords();

  records.set(buildStatusRecord({ id: 'a' }));
  records.set(buildStatusRecord({ id: 'a/b' }));
  records.set(buildStatusRecord({ id: 'ab' }));
  records.set(buildStatusRecord());
  records.clear('a');

  expect(records.collectChildren().map((record) => record.id)).toStrictEqual(['ab']);
});

test('it clears every record for a clear with no id', () => {
  const records = createStatusRecords();

  records.set(buildStatusRecord({ id: 'a' }));
  records.set(buildStatusRecord());
  records.clear('');

  expect([records.findRoot(), records.collectChildren()]).toStrictEqual([null, []]);
});

test('it evicts the record updated longest ago past 256 records', () => {
  const records = createStatusRecords();

  for (let index = 0; index < 256; index++) {
    records.set(buildStatusRecord({ id: `r${index}` }));
  }

  records.set(buildStatusRecord({ id: 'r0' }));
  records.set(buildStatusRecord({ id: 'extra' }));

  const ids = records.collectChildren().map((record) => record.id);

  expect([ids.length, ids.includes('r0'), ids.includes('r1'), ids.includes('extra')]).toStrictEqual(
    [256, true, false, true],
  );
});

test('it drops the records that work or wait when the process ends', () => {
  const records = createStatusRecords();

  records.set(buildStatusRecord({ id: 'a', state: 'working' }));
  records.set(buildStatusRecord({ id: 'b', state: 'blocked' }));
  records.set(buildStatusRecord({ id: 'c', state: 'done' }));
  records.set(buildStatusRecord({ id: 'd', state: 'error' }));
  records.set(buildStatusRecord({ id: 'e', state: 'idle' }));
  records.dropUnfinished();

  expect(records.collectChildren().map((record) => record.id)).toStrictEqual(['c', 'd', 'e']);
});

test('it drops every record on a reset', () => {
  const records = createStatusRecords();

  records.set(buildStatusRecord({ id: 'a', state: 'done' }));
  records.reset();

  expect(records.collectChildren()).toStrictEqual([]);
});
