import { expect, test } from 'bun:test';
import { formatStatusClear, formatStatusReport } from './format-status-report';

test('it writes the root record with no id', () => {
  expect(
    formatStatusReport({
      id: '',
      state: 'working',
      kind: null,
      progress: null,
      title: null,
      message: '1 session working',
    }),
  ).toBe('\u001B]7501;state=working:app=atc:msg=MSBzZXNzaW9uIHdvcmtpbmc=\u001B\\');
});

test('it writes the id, kind, progress and title of a record', () => {
  expect(
    formatStatusReport({
      id: 'a1/b',
      state: 'blocked',
      kind: 'question',
      progress: 7,
      title: 'Plan',
      message: null,
    }),
  ).toBe(
    '\u001B]7501;state=blocked:app=atc:id=a1/b:kind=question:progress=7:title=UGxhbg==\u001B\\',
  );
});

test.each([
  { id: '', sequence: '\u001B]7501;state=clear\u001B\\' },
  { id: 'a1', sequence: '\u001B]7501;state=clear:id=a1\u001B\\' },
])('it clears the record with id "$id"', (row) => {
  expect(formatStatusClear(row.id)).toBe(row.sequence);
});
