import { isRecord } from '@atc/core';
import { createFleetClient, formatScopeRemedy } from '@atc/fleet-api';
import type { FleetCaller, FleetRouter } from '@atc/fleet-api';
import type { Principal } from '@atc/protocol';
import { GRANT_SCOPES } from '@atcx/contract';
import type { GrantScope } from '@atcx/contract';
import { McpServer, fromJsonSchema, isSpecType } from '@modelcontextprotocol/server';
import type {
  CallToolResult,
  JsonSchemaType,
  JsonSchemaValidator,
  jsonSchemaValidator,
} from '@modelcontextprotocol/server';
import { Ajv, AjvJsonSchemaValidator } from '@modelcontextprotocol/server/validators/ajv';
import invariant from 'tiny-invariant';
import { z } from 'zod';
import { unwrapUncodedError } from '../errors/unwrap-uncoded-error';
import type { RegisteredAgent } from './build-spawn-descriptions';
import { buildToolErrorContent } from './build-tool-error-content';
import { buildToolList } from './build-tool-list';
import { formatToolError } from './format-tool-error';
import { MCP_TOOLS } from './mcp-tools';
import { runTool } from './run-tool';
import type { MCPToolDefinition, ToolContext } from './types';

interface MCPServerDeps {
  readonly caller: FleetCaller;

  readonly router: FleetRouter;

  readonly principal: Principal | null;
  readonly build: string;
  readonly toolContext: ToolContext;

  readonly scopes?: readonly GrantScope[];

  // Asks which scopes the caller holds now, as the fleet context does.
  readonly readCurrentScopes?: () => Promise<readonly GrantScope[] | null>;
}

const SERVER_INSTRUCTIONS =
  "A failed tool call returns isError true with the error as text and structuredContent { code, problem }. code is the atc error code, such as no_such_session. problem is present only when the daemon names a cause within that code, such as host_asleep under unsupported_operation. An error result holds no other structured field, and a tool's output schema describes only its successful result.";

const isListToolsResult = isSpecType.ListToolsResult;

// zod writes a string's prefix rule as a `starts_with` format beside the
// pattern that checks it, and Ajv warns on every format it does not know.
const ajv = new Ajv({
  strict: false,
  validateFormats: true,
  validateSchema: false,
  allErrors: true,
  formats: { starts_with: true },
});

const ajvValidator = new AjvJsonSchemaValidator(ajv);

// Ajv keeps every schema object it compiles, and each HTTP request builds its
// tools afresh, so each schema text maps to the one object Ajv compiles.
const canonicalSchemas = new Map<string, JsonSchemaType>();

// The SDK compiles a tool's schemas when the tool registers, which costs
// every tool on each start, so each schema compiles on its first call instead.
const schemaValidator: jsonSchemaValidator = {
  getValidator<T>(schema: JsonSchemaType): JsonSchemaValidator<T> {
    let compiled: JsonSchemaValidator<T> | null = null;

    return (input) => {
      if (compiled === null) {
        const text = JSON.stringify(schema);
        const canonical = canonicalSchemas.get(text) ?? schema;

        canonicalSchemas.set(text, canonical);

        compiled = ajvValidator.getValidator<T>(canonical);
      }

      return compiled(input);
    };
  },
};

export function createMCPServer(deps: MCPServerDeps): McpServer {
  const server = new McpServer(
    { name: 'atc', version: deps.build },
    { capabilities: { tools: { listChanged: false } }, instructions: SERVER_INSTRUCTIONS },
  );

  for (const tool of buildToolList(deps.caller.features, null)) {
    const definition = MCP_TOOLS.find((candidate) => candidate.name === tool.name);

    invariant(definition, `the tool table holds no scope for ${tool.name}`);

    server.registerTool(
      tool.name,
      {
        description: tool.description,
        inputSchema: fromJsonSchema(tool.inputSchema, schemaValidator),
        ...(tool.outputSchema === undefined
          ? {}
          : { outputSchema: fromJsonSchema(tool.outputSchema, schemaValidator) }),
        annotations: tool.annotations,
        scopeChallenge: (call) => {
          const scope = pickCallScope(definition, call.request.params?.['arguments']);

          return deps.scopes === undefined || deps.scopes.includes(scope)
            ? undefined
            : {
                scopes: [scope],
                errorDescription: formatScopeChallenge(definition, deps.principal, scope),
              };
        },
      },
      (args: unknown) => answerToolCall(deps, tool.name, args),
    );
  }

  // McpServer answers tools/list with the descriptions fixed at registration, but the
  // spawn tool's description must name the agents the daemon has when the list is
  // requested, so this handler builds the list per request.
  server.server.setRequestHandler('tools/list', async () => {
    await deps.caller.waitForDaemon();

    const agents = await tryReadAgents(deps);

    const result = { tools: buildToolList(deps.caller.features, agents) };

    invariant(isListToolsResult(result), 'the tool table builds a list outside MCP');

    return result;
  });

  return server;
}

function pickCallScope(definition: MCPToolDefinition, args: unknown): GrantScope {
  return definition.fullDetailScope !== undefined && isRecord(args) && args['detail'] === 'full'
    ? definition.fullDetailScope
    : definition.scope;
}

function formatScopeChallenge(
  definition: MCPToolDefinition,
  principal: Principal | null,
  scope: GrantScope,
): string {
  const remedy =
    definition.isOwnerOnly === true
      ? "this tool is open to the daemon's owner only"
      : formatScopeRemedy(principal, [scope]);

  return `this token lacks the ${scope} scope; ${remedy}`;
}

async function answerToolCall(
  deps: MCPServerDeps,
  name: string,
  args: unknown,
): Promise<CallToolResult> {
  const input = isRecord(args) ? args : {};

  try {
    const client = createFleetClient(deps.router, {
      principal: deps.principal,
      scopes: deps.scopes ?? GRANT_SCOPES,
      ...(deps.readCurrentScopes === undefined
        ? {}
        : { readCurrentScopes: deps.readCurrentScopes }),
    });

    const result = await runTool(client, name, input, deps.toolContext);

    return {
      content: [{ type: 'text', text: result.text }],
      ...(result.structured === null ? {} : { structuredContent: result.structured }),
    };
  } catch (error_) {
    const error = unwrapUncodedError(error_);
    const detail = buildToolErrorContent(error);

    return {
      content: [{ type: 'text', text: formatToolError(error) }],
      ...(detail === null ? {} : { structuredContent: detail }),
      isError: true,
    };
  }
}

// The part of an agents.list answer the spawn descriptions read.
const ROSTER_AGENT_SCHEMA = z.object({ id: z.string(), installed: z.boolean() });
const AGENT_ROSTER_SCHEMA = z.object({ agents: z.array(ROSTER_AGENT_SCHEMA) });

// The daemon counts agents.list as a read, so a caller without the read scope gets no roster.
async function tryReadAgents(deps: MCPServerDeps): Promise<RegisteredAgent[] | null> {
  if (deps.scopes !== undefined && !deps.scopes.includes('read')) {
    return null;
  }

  try {
    const client = createFleetClient(deps.router, {
      principal: deps.principal,
      scopes: deps.scopes ?? GRANT_SCOPES,
    });

    const answer = await client.agents.list({});

    const parsed = AGENT_ROSTER_SCHEMA.safeParse(answer);

    return parsed.success ? parsed.data.agents : null;
  } catch {
    return null;
  }
}
