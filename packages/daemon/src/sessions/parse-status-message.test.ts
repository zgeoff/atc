import { expect, test } from 'bun:test';
import { buildStatusRecord } from '../test-utils/build-status-record';
import { encodeStatusText as encode } from '../test-utils/encode-status-text';
import { parseStatusMessage } from './parse-status-message';

test('#parseStatusMessage reads a query', () => {
  expect(parseStatusMessage('?')).toStrictEqual({ kind: 'query' });
});

test('#parseStatusMessage reads a report with every key', () => {
  const body = `state=blocked:kind=permission:progress=40:app=claude-code:id=/shell/b5:title=${encode('Build')}:msg=${encode('approve Bash: uname')}`;

  expect(parseStatusMessage(body)).toStrictEqual({
    kind: 'report',
    record: buildStatusRecord({
      state: 'blocked',
      kind: 'permission',
      progress: 40,
      app: 'claude-code',
      id: 'shell/b5',
      title: 'Build',
      message: 'approve Bash: uname',
    }),
  });
});

test.each(['idle', 'working', 'done', 'blocked', 'error'] as const)(
  '#parseStatusMessage accepts state %s',
  (state) => {
    expect(parseStatusMessage(`state=${state}`)).toStrictEqual({
      kind: 'report',
      record: buildStatusRecord({ state }),
    });
  },
);

test.each([
  ['an unknown state', 'state=sleeping'],
  ['no state', 'app=claude-code'],
  ['an empty body', ''],
  ['an id with an empty segment', 'state=idle:id=a//b'],
  ['an id with nine segments', 'state=idle:id=a/b/c/d/e/f/g/h/i'],
  ['an id segment over 32 bytes', `state=idle:id=${'a'.repeat(33)}`],
  [
    'an id over 128 bytes',
    `state=idle:id=${Array.from({ length: 7 }, () => 'a'.repeat(30)).join('/')}`,
  ],
  ['an id with a comma and an equals sign', 'state=idle:id=a,b=c'],
  ['an id segment with a character outside the grammar', 'state=idle:id=a=b'],
  ['a key over 16 bytes', `state=idle:${'a'.repeat(17)}=1`],
  ['a clear with a msg that holds a control character', `state=clear:msg=${encode('a\nb')}`],
  ['a clear with a title that is not base64', 'state=clear:title=YQ='],
  ['a msg with padding that is not a whole group', 'state=idle:msg=YQ='],
  ['a msg whose length cannot be base64', 'state=idle:msg=YQQQQ'],
  ['a msg with a control character', `state=idle:msg=${encode('one\ntwo')}`],
  ['a title with a control character', `state=idle:title=${encode('a\u001Bb')}`],
  ['a msg that is not UTF-8', `state=idle:msg=${Buffer.from([0xff, 0xfe]).toString('base64')}`],
  ['a msg over 2048 decoded bytes', `state=idle:msg=${encode('a'.repeat(2049))}`],
  ['a title over 192 decoded bytes', `state=idle:title=${encode('a'.repeat(193))}`],
  ['a title over 256 encoded bytes', `state=idle:title=${'A'.repeat(257)}`],
  ['a msg over 2732 encoded bytes', `state=idle:msg=${'A'.repeat(2733)}`],
])('#parseStatusMessage refuses %s', (_name, body) => {
  expect(parseStatusMessage(body)).toBeNull();
});

test('#parseStatusMessage keeps a msg at its decoded limit', () => {
  const message = 'a'.repeat(2048);

  expect(parseStatusMessage(`state=idle:msg=${encode(message)}`)).toStrictEqual({
    kind: 'report',
    record: buildStatusRecord({ state: 'idle', message }),
  });
});

test('#parseStatusMessage skips a pair that is malformed', () => {
  const body = 'state=working:novalue:Bad=x:=1:note=a b:progress=7';

  expect(parseStatusMessage(body)).toStrictEqual({
    kind: 'report',
    record: buildStatusRecord({ progress: 7 }),
  });
});

test('#parseStatusMessage reads a report whose pairs hold whitespace around keys and values', () => {
  expect(parseStatusMessage('state = working : progress = 7 ')).toStrictEqual({
    kind: 'report',
    record: buildStatusRecord({ state: 'working', progress: 7 }),
  });
});

test('#parseStatusMessage refuses an app over 32 bytes', () => {
  expect(parseStatusMessage(`state=idle:app=${'a'.repeat(33)}`)).toBeNull();
});

test('#parseStatusMessage treats an app with a slash as no app', () => {
  expect(parseStatusMessage('state=idle:app=a/b')).toStrictEqual({
    kind: 'report',
    record: buildStatusRecord({ state: 'idle', app: null }),
  });
});

test.each(['YQ', 'YQ==', 'YWI', 'YWI='])(
  '#parseStatusMessage reads base64 %s with its padding as it stands',
  (encoded) => {
    expect(parseStatusMessage(`state=idle:msg=${encoded}`)).toMatchObject({ kind: 'report' });
  },
);

test('#parseStatusMessage ignores an unknown key', () => {
  expect(parseStatusMessage('state=idle:colour=red')).toStrictEqual({
    kind: 'report',
    record: buildStatusRecord({ state: 'idle' }),
  });
});

test('#parseStatusMessage lets the last of a repeated key win', () => {
  expect(parseStatusMessage('state=idle:state=done')).toStrictEqual({
    kind: 'report',
    record: buildStatusRecord({ state: 'done' }),
  });
});

test.each([
  ['a kind on a state other than blocked', 'state=working:kind=question'],
  ['a progress on a state other than working or blocked', 'state=done:progress=50'],
  ['a progress over 100', 'state=working:progress=101'],
  ['a progress that is not a number', 'state=working:progress=half'],
  ['a kind that is unknown', 'state=blocked:kind=magic'],
])('#parseStatusMessage drops %s', (_name, body) => {
  const result = parseStatusMessage(body);

  expect(result).toMatchObject({ kind: 'report', record: { kind: null, progress: null } });
});

test('#parseStatusMessage removes bidi overrides and invisible characters from a msg', () => {
  const message = encode('safe‮txt​end﻿');

  expect(parseStatusMessage(`state=idle:msg=${message}`)).toMatchObject({
    record: { message: 'safetxtend' },
  });
});

test('#parseStatusMessage reads a clear', () => {
  expect(parseStatusMessage('state=clear:id=b5')).toStrictEqual({ kind: 'clear', id: 'b5' });
  expect(parseStatusMessage('state=clear')).toStrictEqual({ kind: 'clear', id: '' });
});

test('#parseStatusMessage reads a msg with multi-byte text', () => {
  expect(parseStatusMessage(`state=idle:msg=${encode('héllo 世界')}`)).toMatchObject({
    record: { message: 'héllo 世界' },
  });
});
