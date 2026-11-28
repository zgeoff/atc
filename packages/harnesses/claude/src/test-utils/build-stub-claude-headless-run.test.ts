import { expect, mock, test } from 'bun:test';
import { buildStubClaudeHeadlessRun } from './build-stub-claude-headless-run';

test('it fires none of the event hooks', () => {
  const runner = buildStubClaudeHeadlessRun();
  const onOutput = mock(() => {});
  const onDone = mock(() => {});
  const onFailed = mock(() => {});

  runner(
    { cwd: '/work', prompt: 'go', reporterSocket: '/run/atc/atc.sock', claudeBin: 'claude' },
    { onOutput, onDone, onFailed },
  );

  expect(onOutput).not.toHaveBeenCalled();
  expect(onDone).not.toHaveBeenCalled();
  expect(onFailed).not.toHaveBeenCalled();
});

test('it returns a handle whose stop returns without throwing', () => {
  const runner = buildStubClaudeHeadlessRun();

  const handle = runner(
    { cwd: '/work', prompt: 'go', reporterSocket: '/run/atc/atc.sock', claudeBin: 'claude' },
    { onOutput: () => {}, onDone: () => {}, onFailed: () => {} },
  );

  expect(() => {
    handle.stop();
  }).not.toThrow();
});
