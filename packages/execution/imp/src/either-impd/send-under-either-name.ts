import { parseProcedure } from './parse-procedure';
import { toProcedureURL } from './to-procedure-url';

const NEW_NAMES: ReadonlyMap<string, string> = new Map([
  ['imps/destroy', 'imps/remove'],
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
  const isUnknown = await readIsUnknownProcedure(response.clone());

  return isUnknown ? fetch(renamed) : response;
}

// impd's whole answer to a name it doesn't know, sent before it runs anything. A proxy's 404 can
// follow a call that ran, so any other body is passed on.
async function readIsUnknownProcedure(response: Response): Promise<boolean> {
  if (response.status !== 404) {
    return false;
  }

  const body = await response.text();

  return body === 'not found';
}
