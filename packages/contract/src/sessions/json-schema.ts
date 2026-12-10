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
  "outputSchema must be a well-formed JSON Schema draft-07 object schema: type 'object' at the top, with no top-level anyOf or oneOf";

// The agent CLIs exit before any result on a draft 2020-12 schema or a top-level union, so a
// schema must describe one object, and names draft-07 when it names a draft at all.
export const OUTPUT_SCHEMA_SCHEMA: z.ZodType<JsonSchema> = z
  .record(z.string(), z.json(), { error: OUTPUT_SCHEMA_ERROR })
  .refine(
    (schema) =>
      schema['type'] === 'object' &&
      schema['anyOf'] === undefined &&
      schema['oneOf'] === undefined &&
      (schema['$schema'] === undefined || DRAFT_07_URIS.has(schema['$schema'])) &&
      isDraft07Schema(schema),
    { message: OUTPUT_SCHEMA_ERROR },
  );

const SIMPLE_TYPES: ReadonlySet<JsonValue> = new Set([
  'array',
  'boolean',
  'integer',
  'null',
  'number',
  'object',
  'string',
]);

const SCHEMA_KEYWORDS = [
  'additionalItems',
  'additionalProperties',
  'contains',
  'else',
  'if',
  'not',
  'propertyNames',
  'then',
] as const;

const SCHEMA_LIST_KEYWORDS = ['allOf', 'anyOf', 'oneOf'] as const;
const SCHEMA_MAP_KEYWORDS = ['definitions', 'patternProperties', 'properties'] as const;

const STRING_KEYWORDS = [
  '$comment',
  '$id',
  '$ref',
  '$schema',
  'contentEncoding',
  'contentMediaType',
  'description',
  'format',
  'pattern',
  'title',
] as const;

const COUNT_KEYWORDS = [
  'maxItems',
  'maxLength',
  'maxProperties',
  'minItems',
  'minLength',
  'minProperties',
] as const;

const NUMBER_KEYWORDS = ['exclusiveMaximum', 'exclusiveMinimum', 'maximum', 'minimum'] as const;
const BOOLEAN_KEYWORDS = ['readOnly', 'uniqueItems', 'writeOnly'] as const;

// Checks the value of each draft-07 keyword a schema holds, and of each schema inside it. An
// unknown keyword passes, as draft-07 allows.
function isDraft07Schema(value: JsonValue): boolean {
  if (typeof value === 'boolean') {
    return true;
  }

  if (!isJsonObject(value)) {
    return false;
  }

  const type = value['type'];
  const items = value['items'];
  const required = value['required'];
  const multipleOf = value['multipleOf'];
  const enumValues = value['enum'];
  const dependencies = value['dependencies'];

  return (
    (type === undefined ||
      SIMPLE_TYPES.has(type) ||
      (isJsonArray(type) && type.length > 0 && type.every((name) => SIMPLE_TYPES.has(name)))) &&
    (items === undefined ||
      isDraft07Schema(items) ||
      (isJsonArray(items) && items.every((item) => isDraft07Schema(item)))) &&
    (required === undefined ||
      (isJsonArray(required) && required.every((name) => typeof name === 'string'))) &&
    (multipleOf === undefined || (typeof multipleOf === 'number' && multipleOf > 0)) &&
    (enumValues === undefined || isJsonArray(enumValues)) &&
    (dependencies === undefined ||
      (isJsonObject(dependencies) &&
        Object.values(dependencies).every(
          (dependency) =>
            isDraft07Schema(dependency) ||
            (isJsonArray(dependency) && dependency.every((name) => typeof name === 'string')),
        ))) &&
    SCHEMA_KEYWORDS.every((key) => value[key] === undefined || isDraft07Schema(value[key])) &&
    SCHEMA_LIST_KEYWORDS.every((key) => isSchemaList(value[key])) &&
    SCHEMA_MAP_KEYWORDS.every((key) => isSchemaMap(value[key])) &&
    STRING_KEYWORDS.every((key) => value[key] === undefined || typeof value[key] === 'string') &&
    COUNT_KEYWORDS.every((key) => value[key] === undefined || isCount(value[key])) &&
    NUMBER_KEYWORDS.every((key) => value[key] === undefined || typeof value[key] === 'number') &&
    BOOLEAN_KEYWORDS.every((key) => value[key] === undefined || typeof value[key] === 'boolean')
  );
}

function isJsonObject(value: JsonValue | undefined): value is JsonSchema {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isJsonArray(value: JsonValue | undefined): value is readonly JsonValue[] {
  return Array.isArray(value);
}

function isSchemaList(value: JsonValue | undefined): boolean {
  return (
    value === undefined ||
    (isJsonArray(value) && value.length > 0 && value.every((item) => isDraft07Schema(item)))
  );
}

function isSchemaMap(value: JsonValue | undefined): boolean {
  return (
    value === undefined ||
    (isJsonObject(value) && Object.values(value).every((item) => isDraft07Schema(item)))
  );
}

function isCount(value: JsonValue | undefined): boolean {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}
