import { z } from 'zod';
import type { AppServerConnection } from './create-app-server-connection';

const THREAD_READ_RESULT_SCHEMA = z.looseObject({
  thread: z.looseObject({ ephemeral: z.boolean().optional() }),
});

export async function probeEphemeralThread(
  conn: AppServerConnection,
  thread: string,
): Promise<boolean> {
  let result: unknown;

  try {
    result = await conn.sendRequest('thread/read', { threadId: thread });
  } catch {
    return false;
  }

  const parsed = THREAD_READ_RESULT_SCHEMA.safeParse(result);

  return parsed.success && parsed.data.thread.ephemeral === true;
}
