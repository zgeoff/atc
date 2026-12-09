import { expect, mock, test } from 'bun:test';
import type { TurnEnd } from '@atcx/contract';
import { buildStubHeadlessRunner } from './build-stub-headless-runner';

test('it records each run with its request and events as still going', () => {
  const stub = buildStubHeadlessRunner();
  const hooks = { onOutput: () => {}, onEnd: () => {} };

  stub.runner({ cwd: '/work/a', prompt: 'first', reporterSocket: '/run/atc/atc.sock' }, hooks);
  stub.runner({ cwd: '/work/b', prompt: 'second', reporterSocket: '/run/atc/atc.sock' }, hooks);

  expect(stub.runs).toStrictEqual([
    {
      request: { cwd: '/work/a', prompt: 'first', reporterSocket: '/run/atc/atc.sock' },
      events: hooks,
      stopped: false,
    },
    {
      request: { cwd: '/work/b', prompt: 'second', reporterSocket: '/run/atc/atc.sock' },
      events: hooks,
      stopped: false,
    },
  ]);
});

test('it marks only the run the daemon stops as stopped', () => {
  const stub = buildStubHeadlessRunner();
  const hooks = { onOutput: () => {}, onEnd: () => {} };

  stub.runner({ cwd: '/work/a', prompt: 'first', reporterSocket: '/run/atc/atc.sock' }, hooks);

  stub
    .runner({ cwd: '/work/b', prompt: 'second', reporterSocket: '/run/atc/atc.sock' }, hooks)
    .stop();

  expect(stub.runs.map((run) => run.stopped)).toStrictEqual([false, true]);
});

test('it emits nothing through the run hooks', () => {
  const stub = buildStubHeadlessRunner();
  const emitted: string[] = [];

  stub.runner(
    { cwd: '/work/a', prompt: 'first', reporterSocket: '/run/atc/atc.sock' },
    {
      onOutput: (text) => {
        emitted.push(`output ${text}`);
      },
      onEnd: (end) => {
        emitted.push(`end ${end.kind}`);
      },
    },
  );

  expect(emitted).toBeEmpty();
});

test('it resolves a wait for a run the daemon starts later with that run', () => {
  const stub = buildStubHeadlessRunner();
  const events = { onOutput: mock(() => {}), onEnd: mock(() => {}) };
  const started = stub.waitForRun(1);

  stub.runner({ cwd: '/work/a', prompt: 'first', reporterSocket: '/run/atc/atc.sock' }, events);
  stub.runner({ cwd: '/work/b', prompt: 'second', reporterSocket: '/run/atc/atc.sock' }, events);

  expect(started).resolves.toStrictEqual({
    request: { cwd: '/work/b', prompt: 'second', reporterSocket: '/run/atc/atc.sock' },
    events,
    stopped: false,
  });
});

test('it resolves a wait for a run the daemon already started with that run', () => {
  const stub = buildStubHeadlessRunner();
  const events = { onOutput: mock(() => {}), onEnd: mock(() => {}) };

  stub.runner({ cwd: '/work/a', prompt: 'first', reporterSocket: '/run/atc/atc.sock' }, events);

  expect(stub.waitForRun(0)).resolves.toStrictEqual({
    request: { cwd: '/work/a', prompt: 'first', reporterSocket: '/run/atc/atc.sock' },
    events,
    stopped: false,
  });
});

test('it reports the end set for the next run before the runner returns, and only for that run', () => {
  const stub = buildStubHeadlessRunner();
  const ends: string[] = [];

  const events = {
    onOutput: () => {},
    onEnd: (end: TurnEnd) => {
      ends.push(end.kind);
    },
  };

  stub.endNextRunWith({ kind: 'failed', reason: 'no_result', detail: 'gone quiet', usage: null });
  stub.runner({ cwd: '/work/a', prompt: 'first', reporterSocket: '/run/atc/atc.sock' }, events);
  stub.runner({ cwd: '/work/b', prompt: 'second', reporterSocket: '/run/atc/atc.sock' }, events);

  expect(ends).toStrictEqual(['failed']);
});

test('it throws the error set for the next run, and runs the run after it', () => {
  const stub = buildStubHeadlessRunner();
  const events = { onOutput: () => {}, onEnd: () => {} };

  stub.throwOnNextRun(new Error('no plugin folder'));

  expect(() =>
    stub.runner({ cwd: '/work/a', prompt: 'first', reporterSocket: '/run/atc/atc.sock' }, events),
  ).toThrowWithMessage(Error, 'no plugin folder');

  expect(() =>
    stub.runner({ cwd: '/work/b', prompt: 'second', reporterSocket: '/run/atc/atc.sock' }, events),
  ).not.toThrow();
});
