// Shows the auth headers pi-ai 1.8.0 sends to the Anthropic API for a given environment, without
// reaching the network: a stub fetch records each request and answers 401. Run it inside
// `unshare -rn` too. Usage: VAR=value bun pi-auth-probe.ts <node_modules> <label>
import { join } from 'node:path';

const [modules, label] = process.argv.slice(2);

if (modules === undefined || label === undefined) {
  throw new Error('usage: bun pi-auth-probe.ts <node_modules> <label>');
}

const AUTH_HEADERS = ['authorization', 'x-api-key', 'anthropic-beta', 'user-agent', 'x-app'];

globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const request = new Request(input, init);

  const headers = Object.fromEntries(AUTH_HEADERS.map((name) => [name, request.headers.get(name)]));
  const body = (await request.json().catch(() => ({}))) as { system?: unknown };
  const system = JSON.stringify(body.system ?? null).slice(0, 120);

  process.stdout.write(`${JSON.stringify({ label, url: request.url, headers, system })}\n`);

  return Response.json(
    { type: 'error', error: { type: 'authentication_error', message: 'stub' } },
    { status: 401 },
  );
}) as typeof fetch;

const pkg = (path: string): Promise<Record<string, any>> =>
  import(join(modules, '@earendil-works', path));

const { Harness, createRegistry, MemoryStorage } = await pkg('pi-durable/dist/index.js');
const { createModels } = await pkg('pi-ai/dist/models.js');
const { anthropicProvider } = await pkg('pi-ai/dist/providers/anthropic.js');
const { BACKGROUND_CONTEXT } = await pkg('chord/dist/context/index.js');

const models = createModels();

models.setProvider(anthropicProvider());

const harness = await Harness.open(
  new MemoryStorage(),
  { models, registry: createRegistry(), settings: { retry: { maxRetries: 0 } } },
  BACKGROUND_CONTEXT,
);

const root = await harness.root(BACKGROUND_CONTEXT, {
  agent: { model: { provider: 'anthropic', modelId: 'claude-sonnet-4-6' } },
});

const settled = await (
  await root.submit({ type: 'input', content: 'Hello.' }, BACKGROUND_CONTEXT)
).wait(BACKGROUND_CONTEXT);

process.stdout.write(
  `${JSON.stringify({ label, settled: settled.status, reason: settled.reason })}\n`,
);

await harness.close(BACKGROUND_CONTEXT);

process.exit(0);
