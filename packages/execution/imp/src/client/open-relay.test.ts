import { expect, test } from 'bun:test';
import { openRelay } from './open-relay';

test('it keeps the unacked bytes within one frame past the window when two writes queue', async () => {
  const ctx = setupTest();
  const relay = openRelay(ctx.accept);

  await Promise.all([
    relay.write(new Uint8Array(300 * 1024).fill(1)),
    relay.write(new Uint8Array(1200 * 1024).fill(2)),
  ]);

  expect({
    maxUnacked: ctx.state.maxUnacked,
    sent: ctx.readSent(),
  }).toStrictEqual({
    maxUnacked: expect.toBeWithin(0, 1_048_576 + 65_536 + 1),
    sent: Buffer.concat([new Uint8Array(300 * 1024).fill(1), new Uint8Array(1200 * 1024).fill(2)]),
  });
});

test('it sends the bytes written before a close, then closes', async () => {
  const ctx = setupTest();
  const relay = openRelay(ctx.accept);
  const write = relay.write(new Uint8Array(1500 * 1024).fill(3));

  relay.close();

  await write;

  expect({
    closed: ctx.state.closed,
    sent: ctx.readSent().length,
  }).toStrictEqual({
    closed: true,
    sent: 1500 * 1024,
  });
});

test('it passes on no data that arrives after a close, while earlier writes drain', async () => {
  const ctx = setupTest();
  const relay = openRelay(ctx.accept);
  const heard: string[] = [];

  relay.onData((data) => {
    heard.push(Buffer.from(data).toString());
  });

  const write = relay.write(new Uint8Array(1500 * 1024).fill(4));

  ctx.readHandlers().onData(Buffer.from('before'));
  relay.close();
  ctx.readHandlers().onData(Buffer.from('after'));

  await write;

  expect(heard).toStrictEqual(['before']);
});

test('it closes at once when nothing waits to be sent', () => {
  const ctx = setupTest();
  const relay = openRelay(ctx.accept);

  relay.close();

  expect(ctx.state.closed).toBe(true);
});

// Sends as impz's reverse relay does: every byte of a send goes out at once, and the send only
// reports whether the unacked bytes are within impd's 1 MiB window. The guest acks every byte in
// flight once the relay waits for room.
function setupTest() {
  const sent: Uint8Array[] = [];
  const state = { unacked: 0, maxUnacked: 0, closed: false };
  let handlers: Parameters<Parameters<typeof openRelay>[0]>[0] | null = null;

  const accept: Parameters<typeof openRelay>[0] = (relayHandlers) => {
    handlers = relayHandlers;

    return {
      send: (data) => {
        sent.push(Uint8Array.from(data));

        state.unacked += data.byteLength;
        state.maxUnacked = Math.max(state.maxUnacked, state.unacked);

        return state.unacked <= 1_048_576;
      },
      waitForRoom: () => {
        state.unacked = Math.min(state.unacked, 1_048_576);

        return Promise.resolve();
      },
      close: () => {
        state.closed = true;
      },
    };
  };

  return {
    accept,
    state,
    readHandlers: () => {
      if (handlers === null) {
        throw new Error('the relay was never accepted');
      }

      return handlers;
    },
    readSent: () => Buffer.concat(sent),
  };
}
