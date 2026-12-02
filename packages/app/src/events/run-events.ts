import { eventsSocketPath } from '@atc/config';
import { buildEventLineState } from './build-event-line-state';
import type { EventLineOptions } from './types';
import { updateEventFeed } from './update-event-feed';

interface EventsIO {
  readonly socketPath: string;
  readonly writeOut: (buf: Buffer) => void;
  readonly printError: (line: string) => void;
  readonly exit: (code: number) => void;
  readonly line?: EventLineOptions;
  readonly now?: () => Date;
}

const processIO: EventsIO = {
  socketPath: eventsSocketPath,
  writeOut: (buf) => {
    process.stdout.write(buf);
  },
  printError: (line) => {
    console.error(line);
  },
  exit: (code) => process.exit(code),
};

export async function runEvents(pretty = false, io: EventsIO = processIO): Promise<void> {
  const closed = Promise.withResolvers<void>();
  const write = pretty ? makePrettyWriter(io) : io.writeOut;
  let bytes = 0;

  try {
    await Bun.connect({
      unix: io.socketPath,
      socket: {
        data(_socket, buf) {
          bytes += buf.byteLength;

          write(buf);
        },
        close() {
          closed.resolve();
        },
        error() {
          closed.resolve();
        },
      },
    });
  } catch (error) {
    // A close that lands while the connect completes fails the connect
    // itself with a reset: the daemon was there and closed the stream.
    if (error instanceof Error && 'code' in error && error.code === 'ECONNRESET') {
      closed.resolve();
    } else {
      io.printError(`atc events: no daemon at ${io.socketPath} — start atc first`);
      io.exit(1);

      return;
    }
  }

  await closed.promise;

  // a close before the first byte means the daemon refused the stream
  if (bytes === 0) {
    io.printError(
      `atc events: the daemon at ${io.socketPath} closed the stream before it sent an event`,
    );

    io.exit(1);
  }
}

function makePrettyWriter(io: EventsIO): (buf: Buffer) => void {
  const state = buildEventLineState();
  const options = io.line ?? readLineOptions();

  const decoder = new TextDecoder();

  let pending = '';

  return (buf) => {
    pending += decoder.decode(buf, { stream: true });

    const lines = pending.split('\n');

    pending = lines.pop() ?? '';

    for (const line of lines) {
      const formatted =
        line === ''
          ? undefined
          : updateEventFeed(line, state, (io.now ?? (() => new Date()))(), options);

      if (formatted !== undefined) {
        io.writeOut(Buffer.from(`${formatted}\n`));
      }
    }
  };
}

function readLineOptions(): EventLineOptions {
  const isTTY = process.stdout.isTTY;

  return {
    color: isTTY && process.env['NO_COLOR'] === undefined,
    ...(isTTY ? { width: process.stdout.columns } : {}),
  };
}
