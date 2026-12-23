import { registerTestCleanup } from '@zgeoff/testing';

interface StubImpdCall {
  readonly procedure: string;
  readonly body: unknown;
  readonly authorization: string | null;
}

interface StubImpd {
  readonly url: string;
  readonly calls: readonly StubImpdCall[];
}

type StubAnswer = Response | Promise<Response>;

export function startStubImpd(answers: Readonly<Record<string, readonly StubAnswer[]>>): StubImpd {
  const calls: StubImpdCall[] = [];

  const left = new Map(Object.entries(answers).map(([name, list]) => [name, [...list]]));

  const answerCall = async (request: Request): Promise<Response> => {
    const procedure = new URL(request.url).pathname.replace('/rpc/', '');

    calls.push({
      procedure,
      body: await request.json(),
      authorization: request.headers.get('authorization'),
    });

    // impd's own words for a name it doesn't know, which the sender compares
    return left.get(procedure)?.shift() ?? new Response('not found', { status: 404 });
  };

  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: answerCall,
  });

  registerTestCleanup(() => server.stop(true));

  return { url: `http://127.0.0.1:${String(server.port)}`, calls };
}
