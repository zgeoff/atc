import { z } from 'zod';

// One chunk of a session's log archive, a tar.gz in base64. The cursor reads the next chunk and is
// null on the last. The size is the archive's whole size in bytes.
export const EXPORT_CHUNK_SCHEMA = z.object({
  data: z.string(),
  offset: z.number(),
  size: z.number(),
  cursor: z.string().nullable(),
});
