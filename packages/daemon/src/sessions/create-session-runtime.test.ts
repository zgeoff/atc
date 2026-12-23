import { expect, mock, onTestFinished, spyOn, test } from 'bun:test';
import { buildStubClock } from '@atc/core/test-utils/build-stub-clock';
import { ignoreRejection } from '@zgeoff/std';
import { buildStatusRecord } from '../test-utils/build-status-record';
import { createScreenModel } from './create-screen-model';
import { createSessionRuntime } from './create-session-runtime';

test('it starts with no hook state', () => {
  expect(createSessionRuntime().harnessState).toBeUndefined();
});

test('it drops the hook state of the previous terminal when a new one boots', () => {
  const runtime = createSessionRuntime();

  runtime.harnessState = { latestPromptID: 'p-1' };

  runtime.resetBoot({ cols: 80, rows: 24 });

  expect(runtime.harnessState).toBeUndefined();
});

test('it drops its unfinished status records when its process ends', () => {
  const runtime = createSessionRuntime();

  runtime.statusRecords.set(buildStatusRecord({ state: 'working' }));
  runtime.statusRecords.set(buildStatusRecord({ state: 'done', id: 'a' }));
  runtime.endProcess();

  expect([runtime.statusRecords.findRoot(), runtime.statusRecords.collectChildren()]).toStrictEqual(
    [null, [buildStatusRecord({ state: 'done', id: 'a' })]],
  );
});

test('it stops its screen model on dispose', () => {
  const runtime = createSessionRuntime();
  const model = createScreenModel(20, 5);

  onTestFinished(() => {
    model.stop();
  });

  const stop = spyOn(model, 'stop');

  runtime.screen = model;

  runtime.dispose();

  expect(stop).toHaveBeenCalledOnce();
  expect(runtime.screen).toBeNull();
});

test('it clears its resize and detect timers on dispose so they never fire', () => {
  const clock = buildStubClock(0);
  const runtime = createSessionRuntime();
  const resize = mock(() => {});
  const detect = mock(() => {});

  runtime.cancelResize = clock.schedule(resize, 20);
  runtime.cancelDetect = clock.schedule(detect, 20);

  runtime.dispose();
  clock.advance(20);

  expect(resize).not.toHaveBeenCalled();
  expect(detect).not.toHaveBeenCalled();
});

test('it leaves its resize and detect timers to fire when it stops only its headless run', () => {
  const clock = buildStubClock(0);
  const runtime = createSessionRuntime();
  const resize = mock(() => {});
  const detect = mock(() => {});

  runtime.cancelResize = clock.schedule(resize, 20);
  runtime.cancelDetect = clock.schedule(detect, 20);
  runtime.headlessRun = { stop: () => Promise.resolve(), abandon: () => {} };

  ignoreRejection(runtime.stopHeadlessRun('start'), 'the stop of this stand-in run only resolves');

  clock.advance(20);

  expect(resize).toHaveBeenCalledOnce();
  expect(detect).toHaveBeenCalledOnce();
});

test('it abandons a live headless run on dispose, so the turn records no end', () => {
  const runtime = createSessionRuntime();
  const stop = mock(() => Promise.resolve());
  const abandon = mock(() => {});

  runtime.headlessRun = { stop, abandon };

  runtime.dispose();

  expect(abandon).toHaveBeenCalledOnce();
  expect(stop).not.toHaveBeenCalled();
  expect(runtime.headlessRun).toBeNull();
});

test('it cancels a pending eject on dispose, and neither starts nor ends its turns', () => {
  const runtime = createSessionRuntime();
  const settle = mock(() => {});
  const stop = mock(() => {});
  const cancel = mock(() => {});

  runtime.pendingEject = { settle, stop, cancel, adopt: () => () => {} };

  runtime.dispose();

  expect({
    settled: settle.mock.calls.length,
    stopped: stop.mock.calls.length,
    canceled: cancel.mock.calls.length,
    isPending: runtime.pendingEject !== null,
  }).toStrictEqual({ settled: 0, stopped: 0, canceled: 1, isPending: false });
});

test('it settles a pending boot waiter on dispose', () => {
  const runtime = createSessionRuntime();
  const resolve = mock(() => {});

  runtime.bootWaiter = resolve;

  runtime.dispose();

  expect(resolve).toHaveBeenCalledOnce();
  expect(runtime.bootWaiter).toBeNull();
});

test('it releases each resource only once when disposed twice', () => {
  const runtime = createSessionRuntime();
  const model = createScreenModel(20, 5);

  onTestFinished(() => {
    model.stop();
  });

  const stopScreen = spyOn(model, 'stop');
  const abandonHeadless = mock(() => {});
  const resolveEject = mock(() => {});
  const resolveBoot = mock(() => {});

  runtime.screen = model;
  runtime.headlessRun = { stop: () => Promise.resolve(), abandon: abandonHeadless };

  runtime.pendingEject = {
    settle: () => {},
    stop: () => {},
    cancel: resolveEject,
    adopt: () => () => {},
  };

  runtime.bootWaiter = resolveBoot;

  runtime.dispose();
  runtime.dispose();

  expect(stopScreen).toHaveBeenCalledOnce();
  expect(abandonHeadless).toHaveBeenCalledOnce();
  expect(resolveEject).toHaveBeenCalledOnce();
  expect(resolveBoot).toHaveBeenCalledOnce();
});
