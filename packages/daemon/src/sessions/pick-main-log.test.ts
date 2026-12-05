import { expect, test } from 'bun:test';
import { pickMainLog } from './pick-main-log';

test('it picks the larger log among the copies of one session', () => {
  expect(
    pickMainLog([
      { name: 'p-one/s1.jsonl', size: 10 },
      { name: 'p-two/s1.jsonl', size: 300 },
    ]),
  ).toStrictEqual({ name: 'p-two/s1.jsonl', size: 300 });
});

test('it breaks a tie by the name that sorts first', () => {
  expect(
    pickMainLog([
      { name: 'p-two/s1.jsonl', size: 10 },
      { name: 'p-one/s1.jsonl', size: 10 },
    ]),
  ).toStrictEqual({ name: 'p-one/s1.jsonl', size: 10 });
});

test('it picks no log from no candidates', () => {
  expect(pickMainLog([])).toBeNull();
});
