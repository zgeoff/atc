import { z } from 'zod';

export interface CollectedProcedure {
  readonly method: string;
  readonly meta: unknown;
  readonly inputKeys: readonly string[];
  readonly inputSchema: z.ZodType;
  readonly outputSchema: unknown;
}

// Every procedure of a contract, by its dotted method name.
export function collectContractProcedures(
  node: unknown,
  path: readonly string[] = [],
): CollectedProcedure[] {
  if (typeof node !== 'object' || node === null) {
    return [];
  }

  const def: unknown = Reflect.get(node, '~orpc');

  if (typeof def === 'object' && def !== null) {
    const method = path.join('.');
    const inputSchema = findOnlySchema(Reflect.get(def, 'inputSchemas'), method);
    const outputSchema = findOnlySchema(Reflect.get(def, 'outputSchemas'), method);

    if (inputSchema instanceof z.ZodType && outputSchema !== undefined) {
      return [
        {
          method,
          meta: Reflect.get(def, 'meta'),
          inputKeys: inputSchema instanceof z.ZodObject ? Object.keys(inputSchema.shape) : [],
          inputSchema,
          outputSchema,
        },
      ];
    }

    return [];
  }

  return Object.entries(node).flatMap(([key, child]) =>
    collectContractProcedures(child, [...path, key]),
  );
}

// A definition lists every schema that its builder was given, and atc gives each side one.
function findOnlySchema(schemas: unknown, method: string): unknown {
  if (!Array.isArray(schemas)) {
    return undefined;
  }

  const listed: unknown[] = schemas;

  if (listed.length > 1) {
    throw new Error(`${method} stacks ${listed.length} schemas on one side`);
  }

  return listed[0];
}
