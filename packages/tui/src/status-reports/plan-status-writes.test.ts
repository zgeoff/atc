import { expect, test } from 'bun:test';
import { buildMockFleetRecord } from '../test-utils/build-mock-fleet-record';
import type { FleetRecord } from './build-fleet-records';
import { formatStatusClear, formatStatusReport } from './format-status-report';
import { planStatusWrites } from './plan-status-writes';

function setupTest() {
  return {
    buildRecord: buildMockFleetRecord,
    planFrom: (held: readonly FleetRecord[], next: readonly FleetRecord[]) =>
      planStatusWrites(planStatusWrites(new Map(), held).sent, next),
  };
}

test('it sends each record of a first plan, parents first', () => {
  const ctx = setupTest();

  const plan = ctx.planFrom(
    [],
    [ctx.buildRecord('a/b'), ctx.buildRecord(''), ctx.buildRecord('a')],
  );

  expect(plan.chunks).toStrictEqual([
    formatStatusReport(ctx.buildRecord('')),
    formatStatusReport(ctx.buildRecord('a')),
    formatStatusReport(ctx.buildRecord('a/b')),
  ]);
});

test('it sends only the record that changed', () => {
  const ctx = setupTest();

  const plan = ctx.planFrom(
    [ctx.buildRecord(''), ctx.buildRecord('a')],
    [ctx.buildRecord(''), ctx.buildRecord('a', 'changed')],
  );

  expect(plan.chunks).toStrictEqual([formatStatusReport(ctx.buildRecord('a', 'changed'))]);
});

test('it sends nothing when no record changed', () => {
  const ctx = setupTest();
  const records = [ctx.buildRecord(''), ctx.buildRecord('a')];

  expect(ctx.planFrom(records, records).chunks).toStrictEqual([]);
});

test('it clears a record that left, and the records under it with the one clear', () => {
  const ctx = setupTest();

  const plan = ctx.planFrom(
    [ctx.buildRecord(''), ctx.buildRecord('a'), ctx.buildRecord('a/b')],
    [ctx.buildRecord('')],
  );

  expect(plan.chunks).toStrictEqual([formatStatusClear('a')]);
});

test('it sends a record again when a clear of its parent took it', () => {
  const ctx = setupTest();

  const plan = ctx.planFrom(
    [ctx.buildRecord(''), ctx.buildRecord('a'), ctx.buildRecord('a/b')],
    [ctx.buildRecord(''), ctx.buildRecord('a/b')],
  );

  expect(plan.chunks).toStrictEqual([
    formatStatusClear('a'),
    formatStatusReport(ctx.buildRecord('a/b')),
  ]);
});
