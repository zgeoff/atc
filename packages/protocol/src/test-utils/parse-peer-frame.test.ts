import { expect, test } from 'bun:test';
import { parsePeerFrame } from './parse-peer-frame';

test('it decodes a response with the body its procedure returned', () => {
  expect(
    parsePeerFrame('{"id":"2","kind":"response","json":{"body":{"json":{"session":"s7"}}}}'),
  ).toStrictEqual({
    kind: 'response',
    id: '2',
    status: 200,
    headers: {},
    body: { session: 's7' },
  });
});

test('it decodes a refusal with its status and error body', () => {
  expect(
    parsePeerFrame(
      '{"id":"3","kind":"response","json":{"status":400,"body":{"json":{"code":"bad_args","message":"no"}}}}',
    ),
  ).toStrictEqual({
    kind: 'response',
    id: '3',
    status: 400,
    headers: {},
    body: { code: 'bad_args', message: 'no' },
  });
});

test('it decodes a response that opens a stream as one with no body', () => {
  expect(
    parsePeerFrame(
      '{"id":"2","kind":"response","json":{"headers":{"content-type":"text/event-stream"}}}',
    ),
  ).toStrictEqual({
    kind: 'response',
    id: '2',
    status: 200,
    headers: { 'content-type': 'text/event-stream' },
    body: undefined,
  });
});

test('it decodes one event of a stream with its data', () => {
  expect(
    parsePeerFrame(
      '{"id":"2","kind":"event-stream","json":{"event":"message","data":{"json":{"ev":"SessionAdded"}}}}',
    ),
  ).toStrictEqual({ kind: 'event', id: '2', event: 'message', data: { ev: 'SessionAdded' } });
});

test('it decodes the abort of a stream', () => {
  expect(parsePeerFrame('{"id":"2","kind":"cancel"}')).toStrictEqual({ kind: 'abort', id: '2' });
});

test.each(['[1]', '{"kind":"response","json":{}}', '{"id":2,"kind":"response","json":{}}'])(
  'it refuses the line %s as a peer frame',
  (line) => {
    expect(() => parsePeerFrame(line)).toThrowWithMessage(
      TypeError,
      `a peer frame is a JSON object with a string id and kind, not ${line}`,
    );
  },
);
