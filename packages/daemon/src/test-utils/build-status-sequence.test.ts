import { expect, test } from 'bun:test';
import { buildStatusSequence } from './build-status-sequence';

test('it wraps a body in OSC 7501 and ST', () => {
  expect(buildStatusSequence('state=idle')).toBe('\u001B]7501;state=idle\u001B\\');
});
