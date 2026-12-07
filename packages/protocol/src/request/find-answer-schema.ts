import { isRecord } from '@atc/core';
import { DAEMON_CONTRACT } from '@atcx/contract';
import { ProcedureContract } from '@orpc/contract';
import { z } from 'zod';

export function findAnswerSchema(method: string): z.ZodType | null {
  let node: unknown = DAEMON_CONTRACT;

  for (const key of method.split('.')) {
    if (!isRecord(node) || !Object.hasOwn(node, key)) {
      return null;
    }

    node = node[key];
  }

  if (!(node instanceof ProcedureContract)) {
    return null;
  }

  // A definition lists every schema that its builder was given, and atc gives an answer one.
  const schemas = node['~orpc'].outputSchemas ?? [];
  const schema: unknown = schemas.length === 1 ? schemas[0] : undefined;

  return schema instanceof z.ZodType ? schema : null;
}
