import { generateKeyPairSync } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createTestCertificate } from '@atc/core/test-utils/create-test-certificate';
import { isRecord } from '@zgeoff/std';
import { registerTestCleanup } from '@zgeoff/testing';
import { createTempDir } from '@zgeoff/testing/fs';

interface StubGitHub {
  // impd's IMP_BROKER_TEST_UPSTREAMS file, which sends its calls to api.github.com here
  readonly upstreamsPath: string;

  // a GitHub App key impd signs with, which this GitHub accepts unread
  readonly privateKey: string;
}

const TOKEN_PATH = /^\/app\/installations\/(?<id>\d+)\/access_tokens$/u;
const INSTALLATION_PATH = /^\/users\/(?<owner>[^/]+)\/installation$/u;
const TOKEN_LIFETIME_MS = 60 * 60_000;

// GitHub's App endpoint, which proves a key; an installation on each user account asked for; and the
// installation token endpoint, minting a token for the repos each request names in the account of
// that installation.
export async function startStubGitHub(): Promise<StubGitHub> {
  const certificate = await createTestCertificate('localhost');

  const owners: string[] = [];

  const server = Bun.serve({
    hostname: 'localhost',
    port: 0,
    tls: { cert: certificate.cert, key: certificate.key },
    fetch: async (request) => {
      const path = new URL(request.url).pathname;

      if (request.method === 'GET' && path === '/app') {
        return Response.json({ id: 1, slug: 'atc-stub' });
      }

      const owner = INSTALLATION_PATH.exec(path)?.groups?.['owner'];

      if (request.method === 'GET' && owner !== undefined) {
        const known = owners.indexOf(owner);
        const index = known === -1 ? owners.push(owner) - 1 : known;

        return Response.json({ id: index + 1, account: { login: owner } });
      }

      const installationID = TOKEN_PATH.exec(path)?.groups?.['id'];

      if (request.method !== 'POST' || installationID === undefined) {
        return Response.json({ message: 'Not Found' }, { status: 404 });
      }

      const text = await request.text();

      const body: unknown = text === '' ? {} : JSON.parse(text);

      const repositories: readonly unknown[] | null =
        isRecord(body) && Array.isArray(body['repositories']) ? body['repositories'] : null;

      const account = owners[Number(installationID) - 1] ?? 'acme';

      return Response.json(
        {
          token: 'ghs_stub',
          expires_at: new Date(Date.now() + TOKEN_LIFETIME_MS).toISOString(),
          ...(repositories === null
            ? {}
            : {
                repositories: repositories.map((name, index) => ({
                  name,
                  full_name: `${account}/${String(name)}`,
                  id: index + 1,
                })),
              }),
        },
        { status: 201 },
      );
    },
  });

  registerTestCleanup(() => server.stop(true));

  const directory = createTempDir('atc-stub-github-');
  const upstreamsPath = join(directory.path, 'upstreams.json');

  writeFileSync(
    upstreamsPath,
    JSON.stringify({
      ca: certificate.cert,
      upstreams: { 'api.github.com': `https://localhost:${String(server.port)}` },
    }),
  );

  const keys = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' },
  });

  return { upstreamsPath, privateKey: keys.privateKey };
}
