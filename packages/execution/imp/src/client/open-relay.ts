import type { ImpRelayConnection } from '../port/imp-port';

type RelayAccept = (
  handlers: Readonly<{
    onData: (data: Uint8Array) => void;
    onEof: () => void;
    onClose: (lost: boolean) => void;
  }>,
) => Readonly<{
  send: (data: Uint8Array) => boolean;
  waitForRoom: () => Promise<void>;
  close: () => void;
}>;

export function openRelay(accept: RelayAccept): ImpRelayConnection {
  const dataListeners: ((data: Uint8Array) => void)[] = [];
  const closeListeners: (() => void)[] = [];
  const endListeners: (() => void)[] = [];

  // Writes go out one after another, so the frames of two lines never interleave.
  let writing: Promise<void> = Promise.resolve();
  let pending = 0;
  let closing = false;

  const relay = accept({
    // A closed relay hears nothing more, though its last answers may still be draining.
    onData: (data) => {
      if (closing) {
        return;
      }

      for (const listener of dataListeners) {
        listener(data);
      }
    },
    onEof: () => {
      for (const listener of endListeners) {
        listener();
      }
    },
    onClose: () => {
      for (const listener of closeListeners) {
        listener();
      }
    },
  });

  return {
    onData: (listener) => {
      dataListeners.push(listener);
    },
    onClose: (listener) => {
      closeListeners.push(listener);
    },
    onEnd: (listener) => {
      endListeners.push(listener);
    },

    write: async (data) => {
      const previous = writing;

      pending += 1;

      writing = (async () => {
        await previous;
        await sendInFrames(relay, data);

        pending -= 1;

        if (pending === 0 && closing) {
          relay.close();
        }
      })();

      await writing;
    },

    // A close waits for the bytes already written, so a last answer reaches the guest.
    close: () => {
      closing = true;

      if (pending === 0) {
        relay.close();
      }
    },
  };
}

// impd's tunnel frame. impd closes a tunnel whose unacked bytes pass its window by more than one
// frame, and the relay's send puts every byte on the wire at once, so each send is one frame.
const FRAME_BYTES = 65_536;

// A closed relay takes bytes and drops them.
async function sendInFrames(relay: ReturnType<RelayAccept>, data: Uint8Array): Promise<void> {
  for (let offset = 0; offset < data.byteLength; offset += FRAME_BYTES) {
    await relay.waitForRoom();

    relay.send(data.subarray(offset, offset + FRAME_BYTES));
  }
}
