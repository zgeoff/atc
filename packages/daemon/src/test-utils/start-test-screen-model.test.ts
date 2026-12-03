import { expect, test } from 'bun:test';
import { startTestScreenModel } from './start-test-screen-model';

test('it starts a screen model that replays what it records', async () => {
  const model = startTestScreenModel(20, 6);

  model.record('hello fleet');

  const replay = await model.captureReplay();

  expect(replay).toInclude('hello fleet');
});
