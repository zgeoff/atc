import { expect, test } from 'bun:test';
import { createLineFeed } from './create-line-feed';

test('it sends each line split across chunks once its newline arrives', () => {
  const feed = createLineFeed();
  const lines: string[] = [];

  feed.onLine((line) => {
    lines.push(line);
  });

  feed.write(new TextEncoder().encode('{"type":"sys'));
  feed.write(new TextEncoder().encode('tem"}\n{"type":"result"}\n'));

  expect(lines).toStrictEqual(['{"type":"system"}', '{"type":"result"}']);
});

test('it keeps the lines written before any listener for the first listener', () => {
  const feed = createLineFeed();
  const lines: string[] = [];

  feed.write(new TextEncoder().encode('plum\npear\n'));

  feed.onLine((line) => {
    lines.push(line);
  });

  expect(lines).toStrictEqual(['plum', 'pear']);
});

test('it sends the last line with no newline when the feed ends', () => {
  const feed = createLineFeed();
  const lines: string[] = [];

  feed.onLine((line) => {
    lines.push(line);
  });

  feed.write(new TextEncoder().encode('plum\npear'));
  feed.end();

  expect(lines).toStrictEqual(['plum', 'pear']);
});

test('it joins a character whose bytes arrive in two chunks', () => {
  const feed = createLineFeed();
  const lines: string[] = [];

  const bytes = new TextEncoder().encode('café\n');

  feed.onLine((line) => {
    lines.push(line);
  });

  feed.write(bytes.subarray(0, 4));
  feed.write(bytes.subarray(4));

  expect(lines).toStrictEqual(['café']);
});
