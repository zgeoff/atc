import { CREATE_OPERATION_SCHEMA } from './create-operation-schema';
import { parseProcedure } from './parse-procedure';
import { sendUnderEitherName } from './send-under-either-name';
import { waitForCreatedImp } from './wait-for-created-imp';

// The next impd renames procedures and answers a create before the imp is made, and it deploys
// before this repo can take the client that knows both. This goes once the repo has that client.
export async function sendToEitherImpd(request: Request): Promise<Response> {
  const response = await sendUnderEitherName(request);

  const isJSON = response.headers.get('content-type')?.startsWith('application/json') === true;

  if (parseProcedure(request.url) !== 'imps/create' || response.status !== 200 || !isJSON) {
    return response;
  }

  const body: unknown = await response.clone().json();

  const started = CREATE_OPERATION_SCHEMA.safeParse(body);

  if (!started.success) {
    return response;
  }

  await response.body?.cancel();

  return waitForCreatedImp(request, started.data.json);
}
