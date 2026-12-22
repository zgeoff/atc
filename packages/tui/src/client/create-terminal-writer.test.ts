import { expect, mock, test } from 'bun:test';
import { Writable } from 'node:stream';
import { waitFor } from '@zgeoff/testing';
import { createTerminalWriter } from './create-terminal-writer';

test('it writes each chunk to the terminal', () => {
  const written: string[] = [];

  const stdout = new Writable({
    decodeStrings: false,
    write: (chunk, _encoding, done) => {
      written.push(String(chunk));

      done();
    },
  });

  const write = createTerminalWriter(stdout, () => {});

  write('first frame');
  write('second frame');

  expect(written).toStrictEqual(['first frame', 'second frame']);
});

test('it reports a write the terminal refuses, with the reason', async () => {
  const onFailure = mock<(message: string) => void>();

  const stdout = new Writable({
    write: (_chunk, _encoding, done) => {
      done(Object.assign(new Error('i/o error, write'), { code: 'EIO' }));
    },
  });

  const write = createTerminalWriter(stdout, onFailure);

  write('one more frame');

  await waitFor(() => {
    expect(onFailure.mock.calls).toStrictEqual([['atc: the terminal takes no more output (EIO)']]);
  });
});
