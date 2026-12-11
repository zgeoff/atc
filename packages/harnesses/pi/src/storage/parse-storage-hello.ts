import { z } from 'zod';
import type { StorageHello } from '../types';

const STORAGE_HELLO_SCHEMA = z.object({
  kind: z.literal('pi-storage'),
  session: z.string().min(1),
  turn: z.number().int().positive(),
  token: z.string().min(1),
  piDurable: z.string().min(1),
});

// null for a line that is no storage hello, such as a hook reporter's line.
export function parseStorageHello(line: string): StorageHello | null {
  try {
    const parsed = STORAGE_HELLO_SCHEMA.safeParse(JSON.parse(line));

    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}
