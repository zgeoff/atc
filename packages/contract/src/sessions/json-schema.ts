import { z } from 'zod';

export type JsonValue =
  | string
  | number
  | boolean
  | null
  | readonly JsonValue[]
  | { readonly [key: string]: JsonValue };

// A JSON Schema document, as a headless turn's outputSchema takes it.
export type JsonSchema = Readonly<Record<string, JsonValue>>;

const DRAFT_07_URIS: ReadonlySet<JsonValue> = new Set([
  'http://json-schema.org/draft-07/schema#',
  'http://json-schema.org/draft-07/schema',
]);

const OUTPUT_SCHEMA_ERROR =
  "outputSchema must be a JSON Schema draft-07 object schema: type 'object' at the top, with no top-level anyOf or oneOf";

// The agent CLIs exit before any result on a draft 2020-12 schema or a top-level union, so a
// schema must describe one object, and names draft-07 when it names a draft at all.
export const OUTPUT_SCHEMA_SCHEMA: z.ZodType<JsonSchema> = z
  .record(z.string(), z.json(), { error: OUTPUT_SCHEMA_ERROR })
  .refine(
    (schema) =>
      schema['type'] === 'object' &&
      schema['anyOf'] === undefined &&
      schema['oneOf'] === undefined &&
      (schema['$schema'] === undefined || DRAFT_07_URIS.has(schema['$schema'])),
    { message: OUTPUT_SCHEMA_ERROR },
  );
