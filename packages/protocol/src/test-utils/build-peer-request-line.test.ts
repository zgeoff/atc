import { expect, test } from 'bun:test';
import { buildPeerRequestLine } from './build-peer-request-line';

test('it encodes a call of a procedure as one peer request line', () => {
  expect(buildPeerRequestLine('1', '/daemon/hello', { client: 'atc/test' })).toBe(
    '{"id":"1","kind":"request","json":{"url":"/daemon/hello","body":{"json":{"client":"atc/test"}}}}\n',
  );
});

test('it encodes the headers a call carries', () => {
  expect(buildPeerRequestLine('4', '/session/list', {}, { 'x-atc-as': 'ci' })).toBe(
    '{"id":"4","kind":"request","json":{"url":"/session/list","headers":{"x-atc-as":"ci"},"body":{"json":{}}}}\n',
  );
});
