import { registerTestCleanup } from '@zgeoff/testing';

interface GitHTTPServer {
  readonly url: string;

  readonly authorizations: string[];

  // The path and query of each request the server answered.
  readonly requests: string[];
  readonly stop: () => Promise<void>;
}

interface GitHTTPServerOptions {
  // Serves a client that sends no credential, as a mirror inside a host does.
  readonly open?: boolean;

  readonly delayMs?: number;

  readonly wait?: (delayMs: number) => Promise<void>;

  readonly onRequest?: () => Promise<void> | void;
}

export function startGitHTTPServer(
  root: string,
  env: Readonly<Record<string, string | undefined>>,
  options: GitHTTPServerOptions = {},
): GitHTTPServer {
  const wait = options.wait ?? Bun.sleep;
  const authorizations: string[] = [];
  const requests: string[] = [];

  const answerRequest = async (request: Request) => {
    const authorization = request.headers.get('authorization');

    if (authorization === null && options.open !== true) {
      return new Response('auth required', {
        status: 401,
        headers: { 'www-authenticate': 'Basic realm="atc"' },
      });
    }

    if (authorization !== null) {
      authorizations.push(authorization);
    }

    if (options.delayMs !== undefined) {
      await wait(options.delayMs);
    }

    await options.onRequest?.();

    const url = new URL(request.url);

    requests.push(`${url.pathname}${url.search}`);

    const body = await request.arrayBuffer();

    const backend = Bun.spawn(['git', 'http-backend'], {
      env: {
        ...env,
        GIT_PROJECT_ROOT: root,
        GIT_HTTP_EXPORT_ALL: '1',
        REQUEST_METHOD: request.method,
        PATH_INFO: url.pathname,
        QUERY_STRING: url.search.slice(1),
        CONTENT_TYPE: request.headers.get('content-type') ?? '',
        HTTP_CONTENT_ENCODING: request.headers.get('content-encoding') ?? '',
        HTTP_GIT_PROTOCOL: request.headers.get('git-protocol') ?? '',
        REMOTE_USER: 'atc',
        REMOTE_ADDR: '127.0.0.1',
      },
      stdin: new Uint8Array(body),
      stdout: 'pipe',
      stderr: 'ignore',
    });

    const raw = await new Response(backend.stdout).arrayBuffer();

    return toCGIResponse(Buffer.from(raw));
  };

  const server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch: answerRequest,
  });

  const stop = registerTestCleanup(() => server.stop(true));

  return {
    url: `http://127.0.0.1:${server.port}/`,
    authorizations,
    requests,
    stop,
  };
}

function toCGIResponse(output: Buffer): Response {
  const split = output.indexOf('\r\n\r\n');
  const headers: [string, string][] = [];
  let status = 200;

  for (const line of output.subarray(0, split).toString('latin1').split('\r\n')) {
    const colon = line.indexOf(':');
    const name = line.slice(0, colon).trim();
    const value = line.slice(colon + 1).trim();

    if (name.toLowerCase() === 'status') {
      status = Number(value.split(' ')[0]);
    } else {
      headers.push([name, value]);
    }
  }

  return new Response(output.subarray(split + 4), { status, headers });
}
