import { connect } from 'node:net';

const FREE_CODES: ReadonlySet<unknown> = new Set(['ENOENT', 'ECONNREFUSED']);

// Whether a process accepts connections on the socket path. A path with no file, and one whose
// process is gone, hold no socket. Any other failure leaves that unknown, so the path counts as
// held.
export function probeHeldSocket(path: string): Promise<boolean> {
  const probed = Promise.withResolvers<boolean>();
  const socket = connect({ path });

  socket.once('connect', () => {
    socket.destroy();
    probed.resolve(true);
  });

  socket.once('error', (error) => {
    probed.resolve(!('code' in error && FREE_CODES.has(error.code)));
  });

  return probed.promise;
}
