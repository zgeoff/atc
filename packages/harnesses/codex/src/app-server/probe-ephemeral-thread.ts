import { z } from 'zod';
import type { AppServerConnection } from './create-app-server-connection';

const THREAD_READ_RESULT_SCHEMA = z.looseObject({
  thread: z.looseObject({ ephemeral: z.boolean().optional() }),
});

export async function probeEphemeralThread(
  conn: AppServerConnection,
  thread: string,
  timeoutMs: number,
): Promise<boolean> {
  const deadline = Promise.withResolvers<unknown>();

  const timer = setTimeout(() => {
    deadline.resolve(null);
  }, timeoutMs);

  let result: unknown;

  try {
    result = await Promise.race([
      conn.sendRequest('thread/read', { threadId: thread }),
      deadline.promise,
    ]);
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }

  const parsed = THREAD_READ_RESULT_SCHEMA.safeParse(result);

  return parsed.success && parsed.data.thread.ephemeral === true;
}
