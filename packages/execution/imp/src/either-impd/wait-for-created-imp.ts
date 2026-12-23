import { buildCreateRefusal } from './build-create-refusal';
import { buildImpdCall } from './build-impd-call';
import { CREATE_OPERATION_SCHEMA } from './create-operation-schema';
import type { CreateOperation } from './create-operation-schema';

const OPEN_STATES: ReadonlySet<string> = new Set(['queued', 'running']);

export async function waitForCreatedImp(
  create: Request,
  started: Readonly<CreateOperation>,
): Promise<Response> {
  let operation = started;

  while (OPEN_STATES.has(operation.state)) {
    const answer = await fetch(
      buildImpdCall(create, 'operations/wait', {
        id: operation.id,
        revision: operation.revision,
      }),
    );

    if (!answer.ok) {
      return answer;
    }

    const body: unknown = await answer.json();

    operation = CREATE_OPERATION_SCHEMA.parse(body).json;
  }

  if (operation.state !== 'succeeded' || operation.impId === null) {
    return buildCreateRefusal(operation);
  }

  return fetch(buildImpdCall(create, 'imps/get', { name: operation.impId }));
}
