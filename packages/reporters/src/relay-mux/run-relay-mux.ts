import { ignoreRejection } from '@zgeoff/std';
import type { RelayMux } from './start-relay-mux';
import { startRelayMux } from './start-relay-mux';

export async function runRelayMux(socketPath: string): Promise<void> {
  process.stdout.on('error', () => {});

  const mux = await startRelayMux({
    socketPath,
    writeStdout: (text) => {
      process.stdout.write(text);
    },
  });

  process.stdin.on('data', (data: Uint8Array) => {
    mux.feed(data);
  });

  process.stdin.on('error', () => {});

  // a closed stdin leaves the listening socket, which keeps the process alive
  process.stdin.resume();

  for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP'] as const) {
    process.once(signal, () => {
      ignoreRejection(
        stopAndExit(mux),
        'the mux stop only waits for its server to close, which cannot fail',
      );
    });
  }
}

async function stopAndExit(mux: RelayMux): Promise<void> {
  await mux.stop();

  process.exit(0);
}
