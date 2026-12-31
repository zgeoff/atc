import { expect, test } from 'bun:test';
import { pickContractCompatFailures } from './pick-contract-compat-failures';

test('it fails a breaking change under an unchanged contract major, marked or not, and says how to pass', () => {
  const failures = pickContractCompatFailures(
    [
      {
        kind: 'breaking',
        method: 'session.spawn',
        path: 'cwd',
        message: 'input: the field is removed or renamed',
      },
    ],
    { features: {}, harmless: {} },
    { isBreakingMarked: true, isMajorRaised: false },
  );

  expect(failures).toStrictEqual([
    'session.spawn cwd: input: the field is removed or renamed; keep the old shape, or raise CONTRACT_MAJOR by one in packages/contract/src/light/contract-major.ts',
  ]);
});

test('it passes a breaking change under a raised contract major', () => {
  const failures = pickContractCompatFailures(
    [
      {
        kind: 'breaking',
        method: 'session.spawn',
        path: 'cwd',
        message: 'input: the field is removed or renamed',
      },
    ],
    { features: {}, harmless: {} },
    { isBreakingMarked: false, isMajorRaised: true },
  );

  expect(failures).toStrictEqual([]);
});

test('it fails a breaking change of the clone mirror that no commit marks', () => {
  const failures = pickContractCompatFailures(
    [
      {
        kind: 'breaking',
        method: 'clone-mirror:fetch',
        path: 'cwd',
        message: 'input: the field is removed or renamed',
      },
    ],
    { features: {}, harmless: {} },
    { isBreakingMarked: false, isMajorRaised: true },
  );

  expect(failures).toStrictEqual([
    'clone-mirror:fetch cwd: input: the field is removed or renamed; keep the old shape, or mark the title with !',
  ]);
});

test('it passes a marked breaking change of the clone mirror under an unchanged contract major', () => {
  const failures = pickContractCompatFailures(
    [
      {
        kind: 'breaking',
        method: 'clone-mirror:fetch',
        path: 'cwd',
        message: 'input: the field is removed or renamed',
      },
    ],
    { features: {}, harmless: {} },
    { isBreakingMarked: true, isMajorRaised: false },
  );

  expect(failures).toStrictEqual([]);
});

test('it fails a new input field with no entry, even when the change is marked and the contract major is raised', () => {
  const failures = pickContractCompatFailures(
    [{ kind: 'new-input-field', method: 'session.spawn', path: 'region', message: 'new' }],
    { features: {}, harmless: {} },
    { isBreakingMarked: true, isMajorRaised: true },
  );

  expect(failures).toStrictEqual([
    'session.spawn region: a new input field with neither a FEATURE_INPUT_FIELDS entry nor a harmless-field entry',
  ]);
});

test('it passes a new input field that FEATURE_INPUT_FIELDS lists', () => {
  const failures = pickContractCompatFailures(
    [{ kind: 'new-input-field', method: 'session.spawn', path: 'region', message: 'new' }],
    { features: { 'session.spawn': { region: 'session.region' } }, harmless: {} },
    { isBreakingMarked: false, isMajorRaised: false },
  );

  expect(failures).toStrictEqual([]);
});

test.each(['fleet:session.spawn', 'fleet-local:session.spawn'])(
  'it passes a new input field of %s that FEATURE_INPUT_FIELDS lists for the daemon procedure',
  (method) => {
    const failures = pickContractCompatFailures(
      [{ kind: 'new-input-field', method, path: 'region', message: 'new' }],
      { features: { 'session.spawn': { region: 'session.region' } }, harmless: {} },
      { isBreakingMarked: false, isMajorRaised: false },
    );

    expect(failures).toStrictEqual([]);
  },
);

test('it passes a new input field that the harmless list explains', () => {
  const failures = pickContractCompatFailures(
    [{ kind: 'new-input-field', method: 'session.spawn', path: 'region', message: 'new' }],
    { features: {}, harmless: { 'session.spawn': { region: 'a label the daemon only logs' } } },
    { isBreakingMarked: false, isMajorRaised: false },
  );

  expect(failures).toStrictEqual([]);
});

test('it fails a new input field whose harmless entry has no reason', () => {
  const failures = pickContractCompatFailures(
    [{ kind: 'new-input-field', method: 'session.spawn', path: 'region', message: 'new' }],
    { features: {}, harmless: { 'session.spawn': { region: '' } } },
    { isBreakingMarked: false, isMajorRaised: false },
  );

  expect(failures).toHaveLength(1);
});
