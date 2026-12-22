import type { Writable } from 'node:stream';

// A write to the terminal returns before it fails, and the stream reports the failure only in its
// error event.
export function createTerminalWriter(
  stdout: Pick<Writable, 'on' | 'write'>,
  onFailure: (message: string) => void,
): (chunk: string) => void {
  stdout.on('error', (error) => {
    const reason = 'code' in error ? String(error.code) : error.message;

    onFailure(`atc: the terminal takes no more output (${reason})`);
  });

  return (chunk) => {
    stdout.write(chunk);
  };
}
