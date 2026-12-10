import { expect, test } from 'bun:test';
import { createSocketRelay } from './create-socket-relay';

function setupTest() {
  const written: number[] = [];
  const room = { bytes: Number.POSITIVE_INFINITY };
  const ended = { count: 0 };

  const socketRelay = createSocketRelay({
    write: (data) => {
      const taken = Math.min(data.length, room.bytes);

      room.bytes -= taken;

      written.push(...data.subarray(0, taken));

      return taken;
    },
    end: () => {
      ended.count += 1;
    },
  });

  return {
    socketRelay,
    room,
    ended,
    readWritten: () => new TextDecoder().decode(new Uint8Array(written)),
  };
}

test('it writes a line with its newline, and settles once the socket takes it', async () => {
  const ctx = setupTest();

  await ctx.socketRelay.relay.writeLine('hello');

  expect(ctx.readWritten()).toBe('hello\n');
});

test('it holds the bytes a full socket refused until the socket drains, and keeps the order of lines', async () => {
  const ctx = setupTest();

  ctx.room.bytes = 3;

  const first = ctx.socketRelay.relay.writeLine('first');
  const second = ctx.socketRelay.relay.writeLine('second');

  ctx.room.bytes = Number.POSITIVE_INFINITY;

  ctx.socketRelay.drain();

  await Promise.all([first, second]);

  expect(ctx.readWritten()).toBe('first\nsecond\n');
});

test('it rejects each line still waiting when the socket closes', () => {
  const ctx = setupTest();

  ctx.room.bytes = 0;

  const waiting = ctx.socketRelay.relay.writeLine('lost');

  ctx.socketRelay.close();

  expect(waiting).rejects.toThrow();
});

test('it rejects a line written after the socket closed', () => {
  const ctx = setupTest();

  ctx.socketRelay.close();

  expect(ctx.socketRelay.relay.writeLine('late')).rejects.toThrow();
});

test('it tells each close listener once when the socket closes twice', () => {
  const ctx = setupTest();
  const closes: string[] = [];

  ctx.socketRelay.relay.onClose(() => {
    closes.push('closed');
  });

  ctx.socketRelay.close();
  ctx.socketRelay.close();

  expect(closes).toStrictEqual(['closed']);
});

test('it hands each line the socket reads to the line listeners', () => {
  const ctx = setupTest();
  const lines: string[] = [];

  ctx.socketRelay.relay.onLine((line) => {
    lines.push(line);
  });

  ctx.socketRelay.readLine('one');
  ctx.socketRelay.readLine('two');

  expect(lines).toStrictEqual(['one', 'two']);
});

test("it tells the end listeners when the socket's peer ends", () => {
  const ctx = setupTest();
  const ends: string[] = [];

  ctx.socketRelay.relay.onEnd(() => {
    ends.push('ended');
  });

  ctx.socketRelay.end();

  expect(ends).toStrictEqual(['ended']);
});

test('it ends the socket and tells the close listeners when the relay closes', () => {
  const ctx = setupTest();
  const closes: string[] = [];

  ctx.socketRelay.relay.onClose(() => {
    closes.push('closed');
  });

  ctx.socketRelay.relay.close();

  expect({ ended: ctx.ended.count, closes }).toStrictEqual({ ended: 1, closes: ['closed'] });
});
