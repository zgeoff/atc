import { expect, test } from 'bun:test';
import { buildOutputCheck } from './build-output-check';

test.each([
  { title: 'an output that matches', output: { fixed: true }, isValid: true },
  { title: 'an output of the wrong type', output: { fixed: 'wrong' }, isValid: false },
  { title: 'an output missing a required property', output: {}, isValid: false },
  { title: 'no output', output: undefined, isValid: false },
])('it reads $title as valid: $isValid against an object schema', (row) => {
  const isOutputValid = buildOutputCheck({
    type: 'object',
    properties: { fixed: { type: 'boolean' } },
    required: ['fixed'],
  });

  expect(isOutputValid(row.output)).toBe(row.isValid);
});

test.each([
  { title: 'any output', output: { fixed: 'anything' }, isValid: true },
  { title: 'no output', output: undefined, isValid: true },
])('it reads $title as valid when the turn has no schema', (row) => {
  const isOutputValid = buildOutputCheck(undefined);

  expect(isOutputValid(row.output)).toBe(row.isValid);
});

test.each([
  { title: 'an output', output: { size: 'large' }, isValid: true },
  { title: 'no output', output: undefined, isValid: false },
])('it reads $title as valid: $isValid against a schema it cannot convert', (row) => {
  const isOutputValid = buildOutputCheck({
    type: 'object',
    properties: { size: { not: { type: 'string' } } },
  });

  expect(isOutputValid(row.output)).toBe(row.isValid);
});

test('it reads no output as invalid against a schema with a default', () => {
  const isOutputValid = buildOutputCheck({ type: 'object', default: { fixed: false } });

  expect(isOutputValid(undefined)).toBe(false);
});
