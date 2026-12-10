import type { JsonSchema } from '@atcx/contract';
import { z } from 'zod';

// zod 4.6 converts most draft-07 schemas, and throws on a few keywords, such as not and if.
// Against a schema it can't convert, an output only has to be present.
export function buildOutputCheck(schema: JsonSchema | undefined): (output: unknown) => boolean {
  if (schema === undefined) {
    return () => true;
  }

  try {
    const outputSchema = z.fromJSONSchema(schema, { defaultTarget: 'draft-7' });

    return (output) => outputSchema.safeParse(output).success;
  } catch {
    return (output) => output !== undefined;
  }
}
