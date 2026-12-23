import { parseProcedure } from './parse-procedure';
import { toProcedureURL } from './to-procedure-url';

const NEW_NAMES: ReadonlyMap<string, string> = new Map([
  ['imps/destroy', 'imps/remove'],
  ['secrets/delete', 'secrets/remove'],
  ['grants/delete', 'grants/remove'],
  ['grants/details', 'grants/list'],
]);

export async function sendUnderEitherName(request: Request): Promise<Response> {
  const newName = NEW_NAMES.get(parseProcedure(request.url));

  if (newName === undefined) {
    return fetch(request);
  }

  const renamed = new Request(toProcedureURL(request.url, newName), request.clone());

  const response = await fetch(request);

  if (!isUnknownProcedure(response)) {
    return response;
  }

  await response.body?.cancel();

  return fetch(renamed);
}

// impd answers a refusal, such as a missing imp, as JSON, and only a path it has no procedure
// for as text.
function isUnknownProcedure(response: Response): boolean {
  const contentType = response.headers.get('content-type') ?? '';

  return response.status === 404 && !contentType.startsWith('application/json');
}
