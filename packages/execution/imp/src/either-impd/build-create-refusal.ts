import type { CreateOperation } from './create-operation-schema';

export function buildCreateRefusal(operation: Readonly<CreateOperation>): Response {
  const code = operation.error?.code ?? operation.state;
  const message = operation.error?.message ?? `operation ${operation.id} ended ${operation.state}`;

  return Response.json({ json: { defined: false, code, message } }, { status: 500 });
}
