import { expect, test } from 'bun:test';
import { createStatusScanner } from './create-status-scanner';

test('it finds a sequence that ends in BEL', () => {
  const scanner = createStatusScanner();

  expect(scanner.write(`\u001B]7501;state=idle\u0007`)).toStrictEqual([
    { kind: 'sequence', body: 'state=idle' },
  ]);
});

test('it finds a sequence that ends in ESC backslash', () => {
  const scanner = createStatusScanner();

  expect(scanner.write(`text\u001B]7501;?\u001B\\more`)).toStrictEqual([
    { kind: 'sequence', body: '?' },
  ]);
});

test('it holds a sequence that a chunk leaves open', () => {
  const scanner = createStatusScanner();
  const first = scanner.write(`\u001B]75`);
  const second = scanner.write(`01;state=wor`);
  const third = scanner.write(`king\u001B`);
  const fourth = scanner.write('\\');

  expect([first, second, third, fourth]).toStrictEqual([
    [],
    [],
    [],
    [{ kind: 'sequence', body: 'state=working' }],
  ]);
});

test('it finds each sequence of a chunk in order', () => {
  const scanner = createStatusScanner();

  expect(scanner.write(`\u001B]7501;?\u0007\u001B[c\u001B]7501;state=done\u0007`)).toStrictEqual([
    { kind: 'sequence', body: '?' },
    { kind: 'sequence', body: 'state=done' },
  ]);
});

test('it skips another OSC and a sequence that other strings hold', () => {
  const scanner = createStatusScanner();
  const scans = scanner.write(`\u001B]0;title\u0007\u001BP7501;?\u001B\\\u001B_7501;?\u001B\\`);

  expect(scans).toStrictEqual([]);
});

test('it drops a sequence that a CAN byte cancels', () => {
  const scanner = createStatusScanner();

  expect(scanner.write(`\u001B]7501;state=idle\u0018rest\u0007`)).toStrictEqual([]);
});

test('it drops a sequence that is over the limit and reads the next one', () => {
  const scanner = createStatusScanner();

  const scans = scanner.write(
    `\u001B]7501;state=idle:msg=${'A'.repeat(5000)}\u0007\u001B]7501;?\u0007`,
  );

  expect(scans).toStrictEqual([{ kind: 'sequence', body: '?' }]);
});

test('it reports a full reset', () => {
  const scanner = createStatusScanner();

  expect(scanner.write(`\u001Bc`)).toStrictEqual([{ kind: 'reset' }]);
});

test('it reports no reset for ESC c inside a CSI or a string', () => {
  const scanner = createStatusScanner();

  expect(scanner.write(`\u001B[1;2c\u001B]0;x\u001B\\\u001BPq\u001B\\`)).toStrictEqual([]);
});

test('it forgets an open sequence after a reset call', () => {
  const scanner = createStatusScanner();

  scanner.write(`\u001B]7501;state=id`);
  scanner.reset();

  expect(scanner.write('le\u0007')).toStrictEqual([]);
});
