import { expect, mock, test } from 'bun:test';
import { ignoreRejection } from '@zgeoff/std';
import { writeLineSteps } from './write-line-steps';

test('it writes every step in order, waiting out each pause, and settles ok', async () => {
  const written: string[] = [];
  const wait = mock(() => Promise.resolve());

  const result = await writeLineSteps(
    ['name', { pauseMs: 100 }, 'argument', '\r'],
    {
      write: (data) => {
        written.push(data);
      },
      isLive: () => true,
      isPermissionPending: () => false,
    },
    wait,
  );

  expect(result).toBe('ok');
  expect(written).toStrictEqual(['name', 'argument', '\r']);
  expect(wait).toHaveBeenCalledExactlyOnceWith(100);
});

test('it writes the steps before the first pause before the call returns', () => {
  const written: string[] = [];
  const pause = Promise.withResolvers<void>();

  ignoreRejection(
    writeLineSteps(
      ['name', { pauseMs: 100 }, 'argument'],
      {
        write: (data) => {
          written.push(data);
        },
        isLive: () => true,
        isPermissionPending: () => false,
      },
      () => pause.promise,
    ),
    'the test checks what is written before the first pause',
  );

  expect(written).toStrictEqual(['name']);
});

test('it stops with dead when the terminal is gone after a pause', async () => {
  const written: string[] = [];
  let live = true;

  const result = await writeLineSteps(
    ['name', { pauseMs: 100 }, 'argument', '\r'],
    {
      write: (data) => {
        written.push(data);
      },
      isLive: () => live,
      isPermissionPending: () => false,
    },
    () => {
      live = false;

      return Promise.resolve();
    },
  );

  expect(result).toBe('dead');
  expect(written).toStrictEqual(['name']);
});

test('it stops with permission_pending when a prompt opens during a pause, before the next write', async () => {
  const written: string[] = [];
  let isPending = false;

  const result = await writeLineSteps(
    ['name', { pauseMs: 100 }, '\r'],
    {
      write: (data) => {
        written.push(data);
      },
      isLive: () => true,
      isPermissionPending: () => isPending,
    },
    () => {
      isPending = true;

      return Promise.resolve();
    },
  );

  expect(result).toBe('permission_pending');
  expect(written).toStrictEqual(['name']);
});
