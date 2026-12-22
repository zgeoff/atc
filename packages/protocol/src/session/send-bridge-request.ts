import { randomUUID } from 'node:crypto';
import { ignoreRejection } from '@zgeoff/std';
import { openBridgeSocket } from './open-bridge-socket';

export async function sendBridgeRequest(
  path: string,
  op: string,
  args: Readonly<Record<string, unknown>>,
  timeoutMs: number,
): Promise<Readonly<Record<string, unknown>> | null> {
  const id = randomUUID();
  const answered = Promise.withResolvers<Readonly<Record<string, unknown>> | null>();

  try {
    const socket = await openBridgeSocket(path, (line) => {
      if (line['id'] === id) {
        answered.resolve(line);
      }
    });

    ignoreRejection(
      (async () => {
        await socket.closed;

        answered.resolve(null);
      })(),
      'the socket settles `closed` when it ends and never rejects it',
    );

    const timer = setTimeout(() => {
      answered.resolve(null);
    }, timeoutMs);

    socket.writeLine({ ...args, version: 1, id, op });

    const answer = await answered.promise;

    clearTimeout(timer);

    socket.end();

    return answer;
  } catch {
    return null;
  }
}
