// Drives the Claude Agent SDK against a local fake of the Messages API, and prints every SDK
// message and every request the fake saw as NDJSON. Run it inside `unshare -rn`, so the CLI
// can reach nothing but loopback. Usage: bun sdk-probe.ts <sdk-dir> <scenario> <scratch-dir>
import { mkdirSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

type Reply =
  | { readonly kind: 'text'; readonly text: string }
  | { readonly kind: 'tool'; readonly name: string; readonly input: unknown }
  | { readonly kind: 'hang' };

const [sdkDir, scenario, scratch] = process.argv.slice(2);

if (sdkDir === undefined || scenario === undefined || scratch === undefined) {
  throw new Error('usage: bun sdk-probe.ts <sdk-dir> <scenario> <scratch-dir>');
}

const USAGE = {
  input_tokens: 1000,
  output_tokens: 50,
  cache_read_input_tokens: 0,
  cache_creation_input_tokens: 0,
};

const MODEL = 'claude-sonnet-4-6';
const SCHEMA = { type: 'object', properties: { fixed: { type: 'boolean' } }, required: ['fixed'] };

const SCRIPTS: Record<string, readonly Reply[]> = {
  plain: [{ kind: 'text', text: 'first answer' }],
  'structured-ok': [
    { kind: 'tool', name: 'StructuredOutput', input: { fixed: true } },
    { kind: 'text', text: 'done' },
  ],
  'structured-bad': Array.from(
    { length: 12 },
    () => ({ kind: 'tool', name: 'StructuredOutput', input: { fixed: 'no' } }) as const,
  ),
  'schema-2020': [
    { kind: 'tool', name: 'StructuredOutput', input: { fixed: true } },
    { kind: 'text', text: 'done' },
  ],
  'schema-union': [
    { kind: 'tool', name: 'StructuredOutput', input: { outcome: 'fixed' } },
    { kind: 'text', text: 'done' },
  ],
  resume: [
    { kind: 'text', text: 'first answer' },
    { kind: 'text', text: 'second answer' },
  ],
  'abort-resume': [
    { kind: 'tool', name: 'Bash', input: { command: 'ls', description: 'list' } },
    { kind: 'hang' },
    { kind: 'text', text: 'after resume' },
  ],
  perms: [
    { kind: 'tool', name: 'Bash', input: { command: 'ls', description: 'list files' } },
    {
      kind: 'tool',
      name: 'Bash',
      input: { command: 'touch made-by-agent', description: 'make a file' },
    },
    { kind: 'tool', name: 'Read', input: { file_path: join(scratch, 'work', 'note.txt') } },
    {
      kind: 'tool',
      name: 'Write',
      input: { file_path: join(scratch, 'work', 'written.txt'), content: 'x' },
    },
    { kind: 'text', text: 'perms done' },
  ],
  'env-bare': [{ kind: 'text', text: 'bare answer' }],
};

const script = SCRIPTS[scenario];

if (script === undefined) {
  throw new Error(`unknown scenario ${scenario}`);
}

let nextReply = 0;
let messageNumber = 0;

function writeLine(record: Record<string, unknown>): void {
  process.stdout.write(`${JSON.stringify(record)}\n`);
}

function summarizeRequest(body: Record<string, unknown>): Record<string, unknown> {
  const messages = Array.isArray(body.messages) ? body.messages : [];

  const tools = Array.isArray(body.tools)
    ? body.tools.map((tool: { name?: string }) => tool.name)
    : [];

  const last = messages.at(-1) as { role?: string; content?: unknown } | undefined;

  const toolResults = Array.isArray(last?.content)
    ? last.content
        .filter((block: { type?: string }) => block.type === 'tool_result')
        .map((block: { content?: unknown; is_error?: boolean }) => ({
          isError: block.is_error === true,
          text: JSON.stringify(block.content).slice(0, 200),
        }))
    : [];

  const structuredTool = Array.isArray(body.tools)
    ? body.tools.find((tool: { name?: string }) => tool.name === 'StructuredOutput')
    : undefined;

  return {
    model: body.model,
    stream: body.stream,
    messages: messages.length,
    tools,
    toolResults,
    ...(structuredTool === undefined
      ? {}
      : { structuredOutputSchema: structuredTool.input_schema }),
  };
}

// The main loop is the request that carries the agent's tools; side requests, such as a title,
// get a short text answer and use no scripted reply.
function pickReply(body: Record<string, unknown>): Reply {
  const tools = Array.isArray(body.tools) ? body.tools : [];

  if (tools.length === 0) {
    return { kind: 'text', text: 'side answer' };
  }

  const reply = script[nextReply] ?? { kind: 'text', text: 'script ran out' };

  nextReply += 1;

  return reply;
}

function encodeEvents(reply: Exclude<Reply, { kind: 'hang' }>): string {
  messageNumber += 1;

  const id = `msg_fake_${messageNumber}`;

  const events: [string, unknown][] = [
    [
      'message_start',
      {
        type: 'message_start',
        message: {
          id,
          type: 'message',
          role: 'assistant',
          model: MODEL,
          content: [],
          stop_reason: null,
          stop_sequence: null,
          usage: { ...USAGE, output_tokens: 1 },
        },
      },
    ],
  ];

  if (reply.kind === 'text') {
    events.push([
      'content_block_start',
      { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    ]);

    events.push([
      'content_block_delta',
      { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: reply.text } },
    ]);
  } else {
    events.push([
      'content_block_start',
      {
        type: 'content_block_start',
        index: 0,
        content_block: {
          type: 'tool_use',
          id: `toolu_fake_${messageNumber}`,
          name: reply.name,
          input: {},
        },
      },
    ]);

    events.push([
      'content_block_delta',
      {
        type: 'content_block_delta',
        index: 0,
        delta: { type: 'input_json_delta', partial_json: JSON.stringify(reply.input) },
      },
    ]);
  }

  events.push(['content_block_stop', { type: 'content_block_stop', index: 0 }]);

  events.push([
    'message_delta',
    {
      type: 'message_delta',
      delta: { stop_reason: reply.kind === 'text' ? 'end_turn' : 'tool_use', stop_sequence: null },
      usage: { output_tokens: USAGE.output_tokens },
    },
  ]);

  events.push(['message_stop', { type: 'message_stop' }]);

  return events.map(([name, data]) => `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`).join('');
}

const server = Bun.serve({
  hostname: '127.0.0.1',
  port: 0,
  async fetch(request) {
    const url = new URL(request.url);

    const body =
      request.method === 'POST'
        ? ((await request.json().catch(() => ({}))) as Record<string, unknown>)
        : {};

    writeLine({
      at: 'fake',
      method: request.method,
      path: url.pathname,
      auth: request.headers.has('x-api-key')
        ? 'x-api-key'
        : request.headers.has('authorization')
          ? 'authorization'
          : 'none',
      ...summarizeRequest(body),
    });

    if (url.pathname !== '/v1/messages') {
      return Response.json(
        { type: 'error', error: { type: 'not_found_error', message: 'fake has no such route' } },
        { status: 404 },
      );
    }

    const reply = pickReply(body);

    if (reply.kind === 'hang') {
      return new Response(new ReadableStream({ start() {} }), {
        headers: { 'content-type': 'text/event-stream' },
      });
    }

    if (body.stream !== true) {
      return Response.json({
        id: 'msg_fake_side',
        type: 'message',
        role: 'assistant',
        model: MODEL,
        content: [{ type: 'text', text: 'side answer' }],
        stop_reason: 'end_turn',
        stop_sequence: null,
        usage: USAGE,
      });
    }

    return new Response(encodeEvents(reply), { headers: { 'content-type': 'text/event-stream' } });
  },
});

const home = join(scratch, 'claude-home');
const work = join(scratch, 'work');

mkdirSync(home, { recursive: true });
mkdirSync(work, { recursive: true });

await Bun.write(join(work, 'note.txt'), 'a note\n');

const baseEnv: Record<string, string> = {
  ANTHROPIC_BASE_URL: `http://127.0.0.1:${server.port}`,
  ANTHROPIC_API_KEY: 'fake-key-for-a-local-fake',
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
  DISABLE_AUTOUPDATER: '1',
};

const env =
  scenario === 'env-bare'
    ? baseEnv
    : { ...baseEnv, HOME: home, CLAUDE_CONFIG_DIR: join(home, '.claude'), PATH: '/usr/bin:/bin' };

const sdk = await import(join(sdkDir, 'sdk.mjs'));

async function runQuery(
  label: string,
  prompt: string,
  extra: Record<string, unknown>,
  abortAfterMs?: number,
): Promise<string | undefined> {
  const controller = new AbortController();

  let sessionID: string | undefined;

  if (abortAfterMs !== undefined) {
    setTimeout(() => controller.abort(), abortAfterMs);
  }

  const options = {
    cwd: work,
    env,
    model: MODEL,
    settingSources: [],
    abortController: controller,
    stderr: (data: string) => writeLine({ at: label, stderr: data.slice(0, 300) }),
    ...extra,
  };

  try {
    for await (const message of sdk.query({ prompt, options })) {
      const record = message as Record<string, unknown>;

      if (record.type === 'system' && record.subtype === 'init') {
        sessionID = String(record.session_id);

        writeLine({
          at: label,
          type: 'system/init',
          session_id: record.session_id,
          tools: record.tools,
          permissionMode: record.permissionMode,
          claude_code_version: record.claude_code_version,
        });

        continue;
      }

      if (record.type === 'result') {
        sessionID = String(record.session_id);

        writeLine({ at: label, ...pickResultFields(record) });
        continue;
      }

      if (record.subtype === 'api_retry') {
        writeLine({
          at: label,
          type: 'system/api_retry',
          detail: JSON.stringify(record).slice(0, 400),
        });

        continue;
      }

      writeLine({ at: label, type: record.type, subtype: record.subtype });
    }

    writeLine({ at: label, stream: 'ended' });
  } catch (error) {
    writeLine({
      at: label,
      stream: 'threw',
      aborted: controller.signal.aborted,
      error: String(error).slice(0, 300),
    });
  }

  return sessionID;
}

function pickResultFields(result: Record<string, unknown>): Record<string, unknown> {
  const keys = [
    'type',
    'subtype',
    'is_error',
    'num_turns',
    'duration_ms',
    'total_cost_usd',
    'usage',
    'modelUsage',
    'structured_output',
    'result',
    'errors',
    'permission_denials',
    'terminal_reason',
    'session_id',
    'stop_reason',
  ];

  return Object.fromEntries(keys.filter((key) => key in result).map((key) => [key, result[key]]));
}

function listTranscripts(root: string): string[] {
  const found: string[] = [];

  const walk = (dir: string, depth: number): void => {
    if (depth > 4) return;

    for (const name of readdirSync(dir)) {
      const path = join(dir, name);

      if (statSync(path).isDirectory()) walk(path, depth + 1);
      else if (name.endsWith('.jsonl')) found.push(path.replace(scratch, '<scratch>'));
    }
  };

  walk(root, 0);

  return found;
}

const structured = { outputFormat: { type: 'json_schema', schema: SCHEMA } };

if (scenario === 'plain' || scenario === 'env-bare') {
  await runQuery('query-1', 'Say hello.', {});
} else if (scenario === 'structured-ok' || scenario === 'structured-bad') {
  await runQuery('query-1', 'Fix it, then report.', structured);
} else if (scenario === 'schema-2020') {
  await runQuery('query-1', 'Fix it, then report.', {
    outputFormat: {
      type: 'json_schema',
      schema: { $schema: 'https://json-schema.org/draft/2020-12/schema', ...SCHEMA },
    },
  });
} else if (scenario === 'schema-union') {
  const union = {
    anyOf: [
      { type: 'object', properties: { outcome: { const: 'fixed' } }, required: ['outcome'] },
      {
        type: 'object',
        properties: { outcome: { const: 'blocked' }, reason: { type: 'string' } },
        required: ['outcome', 'reason'],
      },
    ],
  };

  await runQuery('query-1', 'Fix it, then report.', {
    outputFormat: { type: 'json_schema', schema: union },
  });
} else if (scenario === 'resume') {
  const sessionID = await runQuery('query-1', 'Say hello.', {});

  await runQuery('query-2', 'Say it again.', { resume: sessionID });
} else if (scenario === 'abort-resume') {
  const sessionID = await runQuery(
    'query-1',
    'List, then wait.',
    { tools: ['Bash'], allowedTools: ['Bash'], permissionMode: 'dontAsk' },
    4000,
  );

  writeLine({ at: 'between', transcripts: listTranscripts(home) });

  await runQuery('query-2', 'Carry on.', {
    resume: sessionID,
    tools: ['Bash'],
    allowedTools: ['Bash'],
    permissionMode: 'dontAsk',
  });
} else if (scenario === 'perms') {
  await runQuery('query-1', 'Look around.', {
    tools: ['Read', 'Bash'],
    allowedTools: ['Read'],
    permissionMode: 'dontAsk',
  });

  writeLine({
    at: 'after',
    madeByAgent:
      Bun.file(join(work, 'made-by-agent')).size > -1 &&
      (await Bun.file(join(work, 'made-by-agent')).exists()),
    written: await Bun.file(join(work, 'written.txt')).exists(),
  });
}

writeLine({ at: 'end', transcripts: listTranscripts(scenario === 'env-bare' ? scratch : home) });

server.stop(true);
process.exit(0);
