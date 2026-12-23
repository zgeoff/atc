import { z } from 'zod';

const OPERATION_ERROR_SCHEMA = z.object({ code: z.string(), message: z.string() });

const OPERATION_SCHEMA = z.object({
  id: z.string(),
  kind: z.literal('imp.create'),
  impId: z.string().nullable(),
  state: z.string(),
  revision: z.int(),
  error: OPERATION_ERROR_SCHEMA.nullable(),
});

export const CREATE_OPERATION_SCHEMA = z.object({ json: OPERATION_SCHEMA });

export type CreateOperation = z.infer<typeof OPERATION_SCHEMA>;
