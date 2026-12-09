import { expect, test } from 'bun:test';
import { KEYS } from '@atc/core/test-utils/keys';
import { buildStubTerminal } from '../test-utils/build-stub-terminal';
import { drawHelp } from './draw-help';
import { measureWidth } from './measure-width';

test('#drawHelp draws one row per key inside its box, with no line cut', () => {
  const terminal = buildStubTerminal();

  drawHelp(terminal.write);

  const boxRows = terminal
    .getText()
    .replaceAll(KEYS.esc, '')
    .split(/\[[0-9;]+H/u)
    .map((row) => row.replaceAll(/\[[0-9;?]*[A-Za-z]/gu, ''))
    .filter((row) => /^[┌│├└]/u.test(row));

  expect(new Set(boxRows.map((row) => measureWidth(row))).size).toBe(1);
  expect(boxRows.filter((row) => row.includes('…'))).toStrictEqual([]);
  expect(boxRows).toHaveLength(20);
});
