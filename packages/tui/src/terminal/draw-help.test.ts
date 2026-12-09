import { expect, test } from 'bun:test';
import { KEYS } from '@atc/core/test-utils/keys';
import { buildStubTerminal } from '../test-utils/build-stub-terminal';
import { drawHelp } from './draw-help';
import { measureWidth } from './measure-width';

test('#drawHelp keeps every row of the key help inside its box, wrapping a long key line', () => {
  const terminal = buildStubTerminal();

  drawHelp(terminal.write);

  const boxRows = terminal
    .getText()
    .replaceAll(KEYS.esc, '')
    .split(/\[[0-9;]+H/u)
    .map((row) => row.replaceAll(/\[[0-9;?]*[A-Za-z]/gu, ''))
    .filter((row) => /^[┌│├└]/u.test(row));

  expect(new Set(boxRows.map((row) => measureWidth(row))).size).toBe(1);

  expect(boxRows).toContainEqual(
    expect.stringMatching(/^│ f {2}jump: type a letter of a name, then the label that +│$/u),
  );

  expect(boxRows).toContainEqual(expect.stringMatching(/^│ {5}shows, to attach it +│$/u));
});
