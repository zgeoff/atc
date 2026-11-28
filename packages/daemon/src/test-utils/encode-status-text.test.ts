import { expect, test } from 'bun:test';
import { encodeStatusText } from './encode-status-text';

test('it encodes text as base64 UTF-8', () => {
  expect(encodeStatusText('héllo')).toBe('aMOpbGxv');
});
