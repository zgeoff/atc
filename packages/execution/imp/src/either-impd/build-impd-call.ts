import { toProcedureURL } from './to-procedure-url';

export function buildImpdCall(caller: Request, procedure: string, input: unknown): Request {
  return new Request(toProcedureURL(caller.url, procedure), {
    method: 'POST',
    headers: caller.headers,
    body: JSON.stringify({ json: input }),
    signal: caller.signal,
    redirect: 'manual',
  });
}
