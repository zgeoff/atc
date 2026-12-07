import { expect, test } from 'bun:test';
import { parsePeerLine } from './parse-peer-line';

test.each<[string, string, unknown]>([
  [
    'a request',
    '{"id":"0","kind":"request","json":{"url":"/daemon/hello","body":{"json":{}}}}',
    { id: '0', kind: 'request', json: { url: '/daemon/hello', body: { json: {} } } },
  ],
  [
    'a request to a path that names no procedure',
    '{"id":"3","kind":"request","json":{"url":"/daemon/ping/"}}',
    { id: '3', kind: 'request', json: { url: '/daemon/ping/' } },
  ],
  ['a cancel', '{"id":"1","kind":"cancel"}', { id: '1', kind: 'cancel' }],
])('it parses %s', (_label, line, message) => {
  const parsed: unknown = parsePeerLine(line);

  expect(parsed).toStrictEqual(message);
});

test.each([
  ['a session bridge request', '{"version":1,"id":"n-1","op":"status.read"}'],
  ['a numeric message id', '{"id":1,"kind":"request","json":{"url":"/daemon/hello"}}'],
  ['a request with no url', '{"id":"1","kind":"request","json":{}}'],
  ['a kind that only a daemon sends', '{"id":"1","kind":"response","json":{}}'],
  ['a kind that no peer sends', '{"id":"1","kind":"greeting"}'],
  ['a frame of oRPC 1', '{"i":"0","p":{"u":"orpc:/daemon/hello"}}'],
  ['a JSON array', '["id"]'],
  ['a line that does not parse', 'not json'],
])('it parses %s as no peer message', (_label, line) => {
  expect(parsePeerLine(line)).toBeNull();
});
