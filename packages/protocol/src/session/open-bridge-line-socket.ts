import { createLineDecoder } from '../wire/create-line-decoder';

export interface BridgeLineSocket {
  readonly writeLine: (line: string) => void;
  readonly end: () => void;

  readonly closed: Promise<void>;
}

// A socket takes only the bytes its buffer has room for, so the rest waits for its drain.
export async function openBridgeLineSocket(
  path: string,
  onLine: (line: string) => void,
): Promise<BridgeLineSocket> {
  const encoder = new TextEncoder();

  const decoder = createLineDecoder();
  const closed = Promise.withResolvers<void>();

  let unsent = new Uint8Array(0);

  const socket = await Bun.connect({
    unix: path,
    socket: {
      data(_socket, buf) {
        for (const line of decoder.splitChunk(buf)) {
          onLine(line);
        }
      },
      drain(bridgeSocket) {
        unsent = unsent.subarray(bridgeSocket.write(unsent));
      },
      close() {
        closed.resolve();
      },
      error() {
        closed.resolve();
      },
    },
  });

  return {
    writeLine: (line) => {
      const bytes = encoder.encode(`${line}\n`);

      const joined = new Uint8Array(unsent.length + bytes.length);

      joined.set(unsent, 0);
      joined.set(bytes, unsent.length);

      unsent = joined.subarray(socket.write(joined));
    },
    end: () => {
      socket.end();
    },
    closed: closed.promise,
  };
}
