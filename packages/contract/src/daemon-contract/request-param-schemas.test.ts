import { expect, test } from 'bun:test';
import { REQUEST_PARAM_SCHEMAS } from './request-param-schemas';

test('it reads the atc scopes a spawn grants its session', () => {
  const result = REQUEST_PARAM_SCHEMAS['session.spawn'].safeParse({
    cwd: '/work/repo',
    atcAccess: ['read', 'kill'],
  });

  expect(result.data?.atcAccess).toStrictEqual(['read', 'kill']);
});

test.each<{ label: string; atcAccess: unknown; path: (string | number)[] }>([
  { label: 'a scope atc does not know', atcAccess: ['read', 'admin'], path: ['atcAccess', 1] },
  { label: 'a scope in another case', atcAccess: ['Read'], path: ['atcAccess', 0] },
  { label: 'an empty scope name', atcAccess: [''], path: ['atcAccess', 0] },
  { label: 'a wildcard scope', atcAccess: ['*'], path: ['atcAccess', 0] },
  { label: 'a scope that is not a string', atcAccess: [1], path: ['atcAccess', 0] },
  { label: 'one scope twice', atcAccess: ['read', 'read'], path: ['atcAccess'] },
  {
    label: 'more scopes than atc has',
    atcAccess: ['read', 'message', 'spawn', 'kill', 'read'],
    path: ['atcAccess'],
  },
  { label: 'a scope string in place of a list', atcAccess: 'read', path: ['atcAccess'] },
])('it refuses a spawn that grants $label', (row) => {
  const result = REQUEST_PARAM_SCHEMAS['session.spawn'].safeParse({
    cwd: '/work/repo',
    atcAccess: row.atcAccess,
  });

  expect(result.error?.issues).toPartiallyContain({ path: row.path });
});

test('it reads a headless spawn with an output schema', () => {
  const result = REQUEST_PARAM_SCHEMAS['session.spawn'].safeParse({
    cwd: '/work/repo',
    prompt: 'list the open bugs',
    mode: 'headless',
    outputSchema: { type: 'object', properties: { count: { type: 'number' } } },
  });

  expect(result.data?.outputSchema).toStrictEqual({
    type: 'object',
    properties: { count: { type: 'number' } },
  });
});

test('it reads a headless spawn whose output schema nests lists, choices and definitions', () => {
  const outputSchema = {
    $schema: 'http://json-schema.org/draft-07/schema#',
    type: 'object',
    properties: {
      bugs: { type: 'array', items: { $ref: '#/definitions/bug' }, minItems: 0 },
      verdict: { enum: ['pass', 'fail'] },
      note: { type: ['string', 'null'], maxLength: 200 },
    },
    required: ['bugs', 'verdict'],
    additionalProperties: false,
    definitions: {
      bug: { type: 'object', properties: { title: { type: 'string' } }, 'x-origin': 'tracker' },
    },
  };

  const result = REQUEST_PARAM_SCHEMAS['session.spawn'].safeParse({
    cwd: '/work/repo',
    prompt: 'list the open bugs',
    mode: 'headless',
    outputSchema,
  });

  expect(result.data?.outputSchema).toStrictEqual(outputSchema);
});

test.each<{ label: string; params: Record<string, unknown>; message: string }>([
  {
    label: 'an output schema on a terminal session',
    params: { prompt: 'list the open bugs', outputSchema: { type: 'object' } },
    message: 'session.spawn takes outputSchema only with mode headless',
  },
  {
    label: 'a headless session with no prompt',
    params: { mode: 'headless' },
    message: 'a headless session.spawn requires a prompt',
  },
  {
    label: 'an output schema that describes no object',
    params: { prompt: 'count', mode: 'headless', outputSchema: { type: 'array' } },
    message:
      "outputSchema must be a well-formed JSON Schema draft-07 object schema: type 'object' at the top, with no top-level anyOf or oneOf",
  },
  {
    label: 'an output schema on draft 2020-12',
    params: {
      prompt: 'count',
      mode: 'headless',
      outputSchema: { type: 'object', $schema: 'https://json-schema.org/draft/2020-12/schema' },
    },
    message:
      "outputSchema must be a well-formed JSON Schema draft-07 object schema: type 'object' at the top, with no top-level anyOf or oneOf",
  },
  {
    label: 'an output schema whose required list is a string',
    params: {
      prompt: 'count',
      mode: 'headless',
      outputSchema: { type: 'object', required: 'result' },
    },
    message:
      "outputSchema must be a well-formed JSON Schema draft-07 object schema: type 'object' at the top, with no top-level anyOf or oneOf",
  },
  {
    label: 'an output schema whose property names an unknown type',
    params: {
      prompt: 'count',
      mode: 'headless',
      outputSchema: { type: 'object', properties: { count: { type: 'integr' } } },
    },
    message:
      "outputSchema must be a well-formed JSON Schema draft-07 object schema: type 'object' at the top, with no top-level anyOf or oneOf",
  },
  {
    label: 'an output schema whose additional properties is a string',
    params: {
      prompt: 'count',
      mode: 'headless',
      outputSchema: { type: 'object', additionalProperties: 'no' },
    },
    message:
      "outputSchema must be a well-formed JSON Schema draft-07 object schema: type 'object' at the top, with no top-level anyOf or oneOf",
  },
  {
    label: 'an empty tool name',
    params: { tools: ['Read', ''] },
    message: 'session.spawn tools must be an array of tool names',
  },
])('it refuses a spawn with $label', (row) => {
  const result = REQUEST_PARAM_SCHEMAS['session.spawn'].safeParse({
    cwd: '/work/repo',
    ...row.params,
  });

  expect(result.error?.issues).toPartiallyContain({ message: row.message });
});
