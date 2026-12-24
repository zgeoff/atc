import { z } from 'zod';

// The contract's procedures that a release may lack, with the prefix each is recorded under.
const OPTIONAL_CONTRACTS = [
  ['FLEET_CONTRACT', 'fleet:'],
  ['LOCAL_FLEET_CONTRACT', 'fleet-local:'],
] as const;

interface ContractSchemas {
  readonly procedures: Readonly<Record<string, { input: unknown; output: unknown }>>;
  readonly event: unknown;
}

// Collects the JSON Schema of each procedure's input and answer and of the event, from the current
// source and from the latest release tag. The second argument is the clone mirror entry's module,
// which a release without that entry omits.
export function collectContractSchemas(contract: unknown, cloneMirror?: unknown): ContractSchemas {
  const procedures: Record<string, { input: unknown; output: unknown }> = {};

  collectSchemas(getExport(contract, 'DAEMON_CONTRACT'), '', procedures);

  for (const [name, prefix] of OPTIONAL_CONTRACTS) {
    if (hasExport(contract, name)) {
      collectSchemas(getExport(contract, name), prefix, procedures);
    }
  }

  if (hasExport(cloneMirror, 'cloneMirrorContract')) {
    collectSchemas(getExport(cloneMirror, 'cloneMirrorContract'), 'clone-mirror:', procedures);
  }

  const event = toJSONSchema(getExport(contract, 'DAEMON_EVENT_SCHEMA'), 'output');

  return { procedures, event };
}

export function writeContractSchemas(
  contract: unknown,
  major: number,
  cloneMirror?: unknown,
): void {
  process.stdout.write(JSON.stringify({ ...collectContractSchemas(contract, cloneMirror), major }));
}

function collectSchemas(
  node: unknown,
  prefix: string,
  procedures: Record<string, { input: unknown; output: unknown }>,
): void {
  for (const [method, procedure] of collectProcedures(node, [])) {
    procedures[`${prefix}${method}`] = {
      input: toJSONSchema(procedure.inputSchema, 'input'),
      output: toJSONSchema(procedure.outputSchema, 'output'),
    };
  }
}

function hasExport(module: unknown, name: string): boolean {
  return typeof module === 'object' && module !== null && name in module;
}

interface ProcedureSchemas {
  readonly inputSchema: unknown;
  readonly outputSchema: unknown;
}

function collectProcedures(node: unknown, path: readonly string[]): [string, ProcedureSchemas][] {
  if (typeof node !== 'object' || node === null) {
    return [];
  }

  const procedure: unknown = Reflect.get(node, '~orpc');

  if (typeof procedure === 'object' && procedure !== null) {
    const method = path.join('.');

    return [
      [
        method,
        {
          inputSchema: findSchema(procedure, 'inputSchema', method),
          outputSchema: findSchema(procedure, 'outputSchema', method),
        },
      ],
    ];
  }

  return Object.entries(node).flatMap(([key, child]) => collectProcedures(child, [...path, key]));
}

// oRPC 2 lists every schema a builder was given under a plural key, and atc gives each side one.
// oRPC 1, which a release may still be built on, holds the one schema under the singular key.
function findSchema(
  definition: object,
  key: 'inputSchema' | 'outputSchema',
  method: string,
): unknown {
  const listed: unknown = Reflect.get(definition, `${key}s`);

  if (!Array.isArray(listed)) {
    return Reflect.get(definition, key);
  }

  const schemas: unknown[] = listed;

  if (schemas.length > 1) {
    throw new Error(
      `${method} stacks ${schemas.length} ${key}s, and the check compares one per side`,
    );
  }

  return schemas[0];
}

function getExport(module: unknown, name: string): unknown {
  if (typeof module !== 'object' || module === null || !(name in module)) {
    throw new Error(`the contract exports no ${name}`);
  }

  return Reflect.get(module, name);
}

function toJSONSchema(schema: unknown, io: 'input' | 'output'): unknown {
  if (!(schema instanceof z.ZodType)) {
    const item = findStreamItemSchema(schema);

    return item === null ? null : toJSONSchema(item, io);
  }

  return z.toJSONSchema(schema, { io, unrepresentable: 'any' });
}

// oRPC keeps the item schema of a stream under a symbol: oRPC 2 names the item `yieldSchema`, and
// oRPC 1 names it `yields`.
function findStreamItemSchema(schema: unknown): unknown {
  const standard: unknown = isObject(schema) ? Reflect.get(schema, '~standard') : null;

  if (!isObject(standard)) {
    return null;
  }

  for (const key of Object.getOwnPropertySymbols(standard)) {
    const details: unknown = Reflect.get(standard, key);

    if (isObject(details)) {
      return Reflect.get(details, 'yieldSchema') ?? Reflect.get(details, 'yields') ?? null;
    }
  }

  return null;
}

function isObject(value: unknown): value is object {
  return typeof value === 'object' && value !== null;
}
