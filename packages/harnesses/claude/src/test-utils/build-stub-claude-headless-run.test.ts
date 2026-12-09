import { expect, mock, test } from 'bun:test';
import { buildStubClaudeHeadlessRun } from './build-stub-claude-headless-run';

test('it fires none of the event hooks', () => {
  const runner = buildStubClaudeHeadlessRun();
  const onOutput = mock(() => {});
  const onEnd = mock(() => {});

  runner(
    { cwd: '/work', prompt: 'go', reporterSocket: '/run/atc/atc.sock', claudeBin: 'claude' },
    { onOutput, onEnd },
  );

  expect(onOutput).not.toHaveBeenCalled();
  expect(onEnd).not.toHaveBeenCalled();
});

test('it returns a handle whose stop returns without throwing', () => {
  const runner = buildStubClaudeHeadlessRun();

  const handle = runner(
    { cwd: '/work', prompt: 'go', reporterSocket: '/run/atc/atc.sock', claudeBin: 'claude' },
    { onOutput: () => {}, onEnd: () => {} },
  );

  expect(() => {
    handle.stop();
  }).not.toThrow();
});
