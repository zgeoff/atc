import { expect, test } from 'bun:test';
import { buildEventLineOptions } from './build-event-line-options';

test('it turns on colour and width for a terminal', () => {
  expect(buildEventLineOptions({ isTTY: true, columns: 80, noColor: false })).toStrictEqual({
    color: true,
    width: 80,
  });
});

test('it turns off colour and width when NO_COLOR is set on a terminal', () => {
  expect(buildEventLineOptions({ isTTY: true, columns: 80, noColor: true })).toStrictEqual({
    color: false,
  });
});

test('it turns off colour and width when output is not a terminal', () => {
  expect(buildEventLineOptions({ isTTY: undefined, columns: 80, noColor: false })).toStrictEqual({
    color: false,
  });
});
