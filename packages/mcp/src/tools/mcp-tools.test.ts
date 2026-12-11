import { expect, test } from 'bun:test';
import { join } from 'node:path';
import { getRecord } from '@atc/core/test-utils/get-record';
import { createFleetClient, createFleetRouter } from '@atc/fleet-api';
import { buildStubFleetCaller } from '@atc/fleet-api/test-utils/build-stub-fleet-caller';
import { FLEET_PROCEDURE_SCOPES } from '@atcx/contract';
import invariant from 'tiny-invariant';
import { z } from 'zod';
import { buildToolScopeCalls } from '../test-utils/build-tool-scope-calls';
import { MCP_TOOLS } from './mcp-tools';
import { runTool } from './run-tool';

test('it declares an agents result whose kind can be any string an adapter declares', () => {
  const schema = MCP_TOOLS.find((tool) => tool.name === 'atc_spawn_options_get')?.outputSchema;

  invariant(schema !== undefined, 'the agents tool declares no output schema');

  const result = {
    daemon: { hostname: 'host', platform: 'linux', arch: 'x64', build: 'atc/test-build' },
    agents: [
      {
        id: 'acme',
        label: 'Acme Agent',
        kind: 'acme-cli',
        installed: true,
        brokerAuth: false,
        brokerRequired: false,
        capabilities: {
          spawn: true,
          headless: false,
          readTranscript: false,
          message: false,
          attach: true,
          screen: true,
          input: true,
        },
        models: null,
        spawnOptions: {
          model: {
            supported: true,
            available: true,
            values: null,
            examples: [],
            default: null,
            backendEffect: 'applied',
            note: null,
          },
          effort: {
            supported: false,
            available: false,
            values: null,
            examples: [],
            default: null,
            backendEffect: null,
            note: null,
          },
          pluginDirs: {
            supported: false,
            available: false,
            values: null,
            examples: [],
            default: null,
            backendEffect: null,
            note: null,
          },
        },
      },
    ],
    targets: [],
    spawnDefaults: { agent: 'acme', target: null },
    configRevision: 'r-1',
    targetErrors: [],
    sources: [],
  };

  const parsed = z.fromJSONSchema(schema).safeParse(result);

  expect(parsed.data).toStrictEqual(result);
});

test('it rejects an agents result whose installed flag is not a boolean', () => {
  const schema = MCP_TOOLS.find((tool) => tool.name === 'atc_spawn_options_get')?.outputSchema;

  invariant(schema !== undefined, 'the agents tool declares no output schema');

  const result = {
    daemon: { hostname: 'host', platform: 'linux', arch: 'x64', build: 'atc/test-build' },
    agents: [
      {
        id: 'acme',
        label: 'Acme Agent',
        kind: 'acme-cli',
        installed: 'yes',
        brokerAuth: false,
        brokerRequired: false,
        capabilities: {
          spawn: true,
          headless: false,
          readTranscript: false,
          message: false,
          attach: true,
          screen: true,
          input: true,
        },
        models: null,
        spawnOptions: {
          model: {
            supported: true,
            available: true,
            values: null,
            examples: [],
            default: null,
            backendEffect: 'applied',
            note: null,
          },
          effort: {
            supported: false,
            available: false,
            values: null,
            examples: [],
            default: null,
            backendEffect: null,
            note: null,
          },
          pluginDirs: {
            supported: false,
            available: false,
            values: null,
            examples: [],
            default: null,
            backendEffect: null,
            note: null,
          },
        },
      },
    ],
    targets: [],
    spawnDefaults: { agent: 'acme', target: null },
    configRevision: 'r-1',
    targetErrors: [],
    sources: [],
  };

  const parsed = z.fromJSONSchema(schema).safeParse(result);

  expect(parsed.error?.issues).toPartiallyContain({ path: ['agents', 0, 'installed'] });
});

test('it gives every tool one of the five scopes', () => {
  expect(MCP_TOOLS).toSatisfyAll((tool: (typeof MCP_TOOLS)[number]) =>
    ['read', 'message', 'spawn', 'kill', 'transcript'].includes(tool.scope),
  );
});

test('it gives each tool its scope and safety hints as the tool table lists them', () => {
  expect(
    Object.fromEntries(
      MCP_TOOLS.map((tool) => [tool.name, { scope: tool.scope, ...tool.annotations }]),
    ),
  ).toStrictEqual({
    atc_sessions_list: {
      scope: 'read',
      readOnlyHint: true,
      destructiveHint: false,
      openWorldHint: false,
    },
    atc_session_spawn: {
      scope: 'spawn',
      readOnlyHint: false,
      destructiveHint: false,
      openWorldHint: true,
    },
    atc_terminal_type: {
      scope: 'spawn',
      readOnlyHint: false,
      destructiveHint: true,
      openWorldHint: true,
    },
    atc_terminal_choose: {
      scope: 'spawn',
      readOnlyHint: false,
      destructiveHint: true,
      openWorldHint: true,
    },
    atc_terminal_read: {
      scope: 'read',
      readOnlyHint: true,
      destructiveHint: false,
      openWorldHint: false,
    },
    atc_session_scope_add: {
      scope: 'spawn',
      readOnlyHint: false,
      destructiveHint: false,
      openWorldHint: false,
    },
    atc_session_export: {
      scope: 'transcript',
      readOnlyHint: true,
      destructiveHint: false,
      openWorldHint: false,
    },
    atc_session_update: {
      scope: 'message',
      readOnlyHint: false,
      destructiveHint: false,
      openWorldHint: false,
    },
    atc_session_stop: {
      scope: 'kill',
      readOnlyHint: false,
      destructiveHint: true,
      openWorldHint: false,
    },
    atc_session_forget: {
      scope: 'kill',
      readOnlyHint: false,
      destructiveHint: true,
      openWorldHint: false,
    },
    atc_session_adopt: {
      scope: 'spawn',
      readOnlyHint: false,
      destructiveHint: true,
      openWorldHint: true,
    },
    atc_session_auth_rebind: {
      scope: 'spawn',
      readOnlyHint: false,
      destructiveHint: true,
      openWorldHint: false,
    },
    atc_session_mark_read: {
      scope: 'message',
      readOnlyHint: false,
      destructiveHint: false,
      openWorldHint: false,
    },
    atc_recent_dirs_list: {
      scope: 'read',
      readOnlyHint: true,
      destructiveHint: false,
      openWorldHint: false,
    },
    atc_daemons_list: {
      scope: 'read',
      readOnlyHint: true,
      destructiveHint: false,
      openWorldHint: false,
    },
    atc_spawn_options_get: {
      scope: 'read',
      readOnlyHint: true,
      destructiveHint: false,
      openWorldHint: false,
    },
    atc_session_get: {
      scope: 'read',
      readOnlyHint: true,
      destructiveHint: false,
      openWorldHint: false,
    },
    atc_transcript_read: {
      scope: 'read',
      readOnlyHint: true,
      destructiveHint: false,
      openWorldHint: false,
    },
    atc_events_read: {
      scope: 'read',
      readOnlyHint: true,
      destructiveHint: false,
      openWorldHint: false,
    },
    atc_message_send: {
      scope: 'message',
      readOnlyHint: false,
      destructiveHint: false,
      openWorldHint: true,
    },
    atc_message_get: {
      scope: 'read',
      readOnlyHint: true,
      destructiveHint: false,
      openWorldHint: false,
    },
  });
});

test('it gives the menu tool the grant scope of the tool that types into the terminal', () => {
  const choose = MCP_TOOLS.find((tool) => tool.name === 'atc_terminal_choose');
  const type = MCP_TOOLS.find((tool) => tool.name === 'atc_terminal_type');

  invariant(type, 'no atc_terminal_type tool');

  expect(choose?.scope).toBe(type.scope);
});

test('it marks every read-scoped tool read-only', () => {
  expect(MCP_TOOLS.filter((tool) => tool.scope === 'read')).toSatisfyAll(
    (tool: (typeof MCP_TOOLS)[number]) => tool.annotations.readOnlyHint,
  );
});

test('it marks no tool outside the read and transcript scopes read-only', () => {
  expect(
    MCP_TOOLS.filter((tool) => tool.scope !== 'read' && tool.scope !== 'transcript'),
  ).toSatisfyAll((tool: (typeof MCP_TOOLS)[number]) => !tool.annotations.readOnlyHint);
});

test('it gives each tool the scope the MCP architecture doc lists for it', async () => {
  const doc = await Bun.file(
    join(import.meta.dir, '../../../../docs/architecture/remote/mcp.md'),
  ).text();

  const rows = doc.matchAll(/^\| `(?<tool>atc_[a-z_]+)` +\| `(?<scope>[a-z]+)` +\|$/gmu);

  expect(
    Object.fromEntries(
      [...rows].map((row) => [row.groups?.['tool'] ?? '', row.groups?.['scope']] as const),
    ),
  ).toStrictEqual(Object.fromEntries(MCP_TOOLS.map((tool) => [tool.name, tool.scope])));
});

test('it names every tool once', () => {
  expect(new Set(MCP_TOOLS.map((tool) => tool.name)).size).toBe(MCP_TOOLS.length);
});

test('it names only tools that exist wherever a description refers to a tool', () => {
  const names = new Set(MCP_TOOLS.map((tool) => tool.name));

  const text = JSON.stringify(MCP_TOOLS.map((tool) => [tool.description, tool.inputSchema]));

  const referred = new Set(text.match(/atc_[a-z]+(?:_[a-z]+)+/gu));

  expect([...referred].filter((name) => !names.has(name))).toStrictEqual([]);
});

test('it declares the written flag as the result of typing a line', () => {
  const tool = MCP_TOOLS.find((candidate) => candidate.name === 'atc_terminal_type');

  expect(tool?.outputSchema).toMatchObject({
    type: 'object',
    properties: { written: { type: 'boolean' } },
    required: ['written'],
  });
});

test('it declares the printed number of a menu option as an optional whole number', () => {
  const tool = MCP_TOOLS.find((candidate) => candidate.name === 'atc_terminal_choose');
  const menu = getRecord(getRecord(tool?.outputSchema ?? {}, 'properties'), 'menu');
  const option = getRecord(getRecord(getRecord(menu, 'properties'), 'options'), 'items');

  expect(option).toMatchObject({
    properties: { printed: { type: 'integer', description: expect.any(String) } },
    required: ['option', 'label', 'checked', 'highlighted'],
  });
});

test('it declares the stopped flag as the result of stopping a session', () => {
  const tool = MCP_TOOLS.find((candidate) => candidate.name === 'atc_session_stop');

  expect(tool?.outputSchema).toMatchObject({
    type: 'object',
    properties: { stopped: { type: 'boolean' } },
    required: ['stopped'],
  });
});

test('it describes the gateway fields of an events page in its output schema', () => {
  const tool = MCP_TOOLS.find((candidate) => candidate.name === 'atc_events_read');
  const properties = getRecord(tool?.outputSchema ?? {}, 'properties');

  expect(Object.keys(properties)).toIncludeAllMembers(['unavailable', 'started', 'truncated']);
  expect(getRecord(properties, 'unavailable')['description']).toBeString();
});

test('it lists the sources a spawn options result holds', () => {
  const tool = MCP_TOOLS.find((candidate) => candidate.name === 'atc_spawn_options_get');

  expect(getRecord(tool?.outputSchema ?? {}, 'properties')).toContainKey('sources');
});

test('it lists no enum in any output schema, so a value a later daemon adds never fails a client', () => {
  const text = JSON.stringify(MCP_TOOLS.map((tool) => tool.outputSchema ?? {}));

  expect(text).not.toInclude('"enum"');
});

test('it accepts the confirm token a forget returns for a host it would destroy', () => {
  const schema = MCP_TOOLS.find((tool) => tool.name === 'atc_session_forget')?.outputSchema;

  invariant(schema !== undefined, 'the forget tool declares no output schema');

  const result = z
    .fromJSONSchema(schema)
    .safeParse({ confirmToken: '9b1f0c2e-forget-token', expiresAt: 1_760_000_060_000 });

  expect(result.data).toStrictEqual({
    confirmToken: '9b1f0c2e-forget-token',
    expiresAt: 1_760_000_060_000,
  });
});

test('it accepts a forget outcome with the workspace it kept', () => {
  const schema = MCP_TOOLS.find((tool) => tool.name === 'atc_session_forget')?.outputSchema;

  invariant(schema !== undefined, 'the forget tool declares no output schema');

  const result = z.fromJSONSchema(schema).safeParse({
    forgotten: true,
    destroyed: false,
    workspace: { outcome: 'kept', path: '/srv/work/shop-main-4', reasons: ['1 stash'] },
  });

  expect(result.data).toStrictEqual({
    forgotten: true,
    destroyed: false,
    workspace: { outcome: 'kept', path: '/srv/work/shop-main-4', reasons: ['1 stash'] },
  });
});

test('it refuses a forget outcome whose forgotten flag is not a boolean', () => {
  const schema = MCP_TOOLS.find((tool) => tool.name === 'atc_session_forget')?.outputSchema;

  invariant(schema !== undefined, 'the forget tool declares no output schema');

  const result = z.fromJSONSchema(schema).safeParse({ forgotten: 'yes', destroyed: false });

  expect(result.error?.issues).toPartiallyContain({ path: ['forgotten'] });
});

test('it refuses a forget outcome whose workspace reasons are not text', () => {
  const schema = MCP_TOOLS.find((tool) => tool.name === 'atc_session_forget')?.outputSchema;

  invariant(schema !== undefined, 'the forget tool declares no output schema');

  const result = z.fromJSONSchema(schema).safeParse({
    forgotten: true,
    destroyed: false,
    workspace: { outcome: 'kept', path: '/srv/work/shop-main-4', reasons: [1] },
  });

  expect(result.error?.issues).toPartiallyContain({ path: ['workspace', 'reasons', 0] });
});

test('it accepts a gateway session list whose entries carry the gateway locator and a parent', () => {
  const schema = MCP_TOOLS.find((tool) => tool.name === 'atc_sessions_list')?.outputSchema;

  invariant(schema !== undefined, 'the list tool declares no output schema');

  const result = {
    sessions: [
      {
        id: 'harbor.1.s-7',
        name: 'lighthouse',
        cwd: '/srv/lighthouse',
        agent: 'claude',
        state: 'exited',
        pinned: false,
        alive: false,
        parent: 'harbor.1.s-6',
        mode: 'pty',
        lastMsg: 'exited',
        createdAt: 1_760_000_000_000,
        locator: { daemon: 'harbor', incarnation: '1', targetID: 'local' },
        lifecycle: { desired: 'sleep', vm: 'asleep', harness: 'suspended', attachment: 'detached' },
      },
    ],
    daemons: [{ name: 'harbor', state: 'refused' }],
  };

  expect(z.fromJSONSchema(schema).safeParse(result).data).toStrictEqual(result);
});

test('it accepts a session read whose prompt, pending, result and record are null', () => {
  const schema = MCP_TOOLS.find((tool) => tool.name === 'atc_session_get')?.outputSchema;

  invariant(schema !== undefined, 'the session read declares no output schema');

  const result = {
    session: {
      id: 's-7',
      name: 'lighthouse',
      cwd: '/srv/lighthouse',
      agent: 'claude',
      state: 'done',
      pinned: false,
      alive: true,
      mode: 'pty',
      lastMsg: 'the beacon is lit',
      createdAt: 1_760_000_000_000,
      locator: { daemonID: 'd-1', targetID: 'local' },
      agentSessionID: 'agent-7',
      lastAttachedAt: 1_760_000_005_000,
      lifecycle: { desired: 'run', harness: 'running' },
    },
    prompt: null,
    lastActivityAt: 1_760_000_000_000,
    pending: null,
    result: null,
    sessionRecord: null,
  };

  expect(z.fromJSONSchema(schema).safeParse(result).data).toStrictEqual(result);
});

test('it rejects a session read whose lifecycle harness is not text', () => {
  const schema = MCP_TOOLS.find((tool) => tool.name === 'atc_session_get')?.outputSchema;

  invariant(schema !== undefined, 'the session read declares no output schema');

  const result = z.fromJSONSchema(schema).safeParse({
    session: {
      id: 's-7',
      name: 'lighthouse',
      cwd: '/srv/lighthouse',
      agent: 'claude',
      state: 'done',
      pinned: false,
      alive: true,
      mode: 'pty',
      lastMsg: 'the beacon is lit',
      createdAt: 1_760_000_000_000,
      locator: { daemonID: 'd-1', targetID: 'local' },
      lifecycle: { harness: 4 },
    },
  });

  expect(result.success).toBe(false);
});

test('it accepts a transcript page whose row holds no time', () => {
  const schema = MCP_TOOLS.find((tool) => tool.name === 'atc_transcript_read')?.outputSchema;

  invariant(schema !== undefined, 'the transcript read declares no output schema');

  const result = {
    rows: [{ role: 'assistant', text: 'The beacon is lit.', tools: [], at: null }],
    cursor: 'b2Zmc2V0',
    more: false,
  };

  expect(z.fromJSONSchema(schema).safeParse(result).data).toStrictEqual(result);
});

test('it accepts a daemon list whose down daemon has no build', () => {
  const schema = MCP_TOOLS.find((tool) => tool.name === 'atc_daemons_list')?.outputSchema;

  invariant(schema !== undefined, 'the daemon list declares no output schema');

  const result = {
    daemons: [{ name: 'harbor', state: 'down', build: null, daemonID: 'd-harbor' }],
    defaultDaemon: 'harbor',
  };

  expect(z.fromJSONSchema(schema).safeParse(result).data).toStrictEqual(result);
});

test('it describes each field of a session entry host in the session get output schema', () => {
  const tool = MCP_TOOLS.find((candidate) => candidate.name === 'atc_session_get');
  const entry = getRecord(getRecord(tool?.outputSchema ?? {}, 'properties'), 'session');
  const fields = getRecord(getRecord(getRecord(entry, 'properties'), 'host'), 'properties');

  expect(Object.keys(fields)).toStrictEqual(['name', 'id', 'issuer']);

  expect(
    Object.values(fields).map((field) => getRecord({ field }, 'field')['description']),
  ).toSatisfyAll((description) => typeof description === 'string');
});

test('it accepts a session entry whose host holds a name, an id and an issuer', () => {
  const tool = MCP_TOOLS.find((candidate) => candidate.name === 'atc_session_get');
  const entry = getRecord(getRecord(tool?.outputSchema ?? {}, 'properties'), 'session');
  const host = getRecord(getRecord(entry, 'properties'), 'host');

  const result = z
    .fromJSONSchema(host)
    .safeParse({ name: 'box-bakery', id: 'host-7', issuer: 'https://hosts.example.test' });

  expect(result.data).toStrictEqual({
    name: 'box-bakery',
    id: 'host-7',
    issuer: 'https://hosts.example.test',
  });
});

test.each(
  MCP_TOOLS.flatMap((tool) =>
    buildToolScopeCalls(tool.name).map(
      (call) => [tool.name, call.served.label, tool.scope, call] as const,
    ),
  ),
)(
  'it lets a token holding only the scope of %s reach each procedure it calls on a %s router',
  async (name, _label, scope, call) => {
    const caller = buildStubFleetCaller({
      features: call.served.features,
      answer: (request) => (request.method === 'events.read' ? call.served.page : {}),
    });

    const client = createFleetClient(
      createFleetRouter({ caller, contract: call.served.contract }),
      { principal: call.served.principal, scopes: [scope] },
    );

    await runTool(client, name, call.args, { callerSessionID: null }).catch(
      (error: unknown) => error,
    );

    expect(caller.requests.map((request) => request.method)).toStrictEqual([...call.methods]);

    expect(
      call.methods.map(
        (method) => Object.entries(FLEET_PROCEDURE_SCOPES).find(([known]) => known === method)?.[1],
      ),
    ).toSatisfyAll((procedureScope) => procedureScope === scope);
  },
);

test('it says that an agent whose Escape dismisses no menu refuses key escape', () => {
  const tool = MCP_TOOLS.find((candidate) => candidate.name === 'atc_terminal_choose');

  invariant(tool !== undefined, 'the choose tool is missing');

  expect(tool.description).toInclude('refuses key escape with unsupported and presses nothing');
});

test.each([
  ['a full transcript read', 'atc_transcript_read', { session: 's1', detail: 'full' }],
  ['a session export', 'atc_session_export', { session: 's1' }],
])('it refuses %s to a token that lacks the transcript scope', async (_label, name, args) => {
  const served = buildToolScopeCalls('atc_session_get')[0]?.served;

  invariant(served !== undefined, 'no served router');

  const caller = buildStubFleetCaller({ features: served.features, answer: () => ({}) });

  const client = createFleetClient(createFleetRouter({ caller, contract: served.contract }), {
    principal: served.principal,
    scopes: ['read', 'message', 'spawn', 'kill'],
  });

  const outcome = await runTool(client, name, args, { callerSessionID: null }).catch(
    (error: unknown) => error,
  );

  expect([caller.requests, outcome]).toMatchObject([[], { code: 'insufficient_scope' }]);
});

test.each([
  [
    'a full transcript read',
    'atc_transcript_read',
    { session: 's1', detail: 'full' },
    'session.readFull',
  ],
  ['a session export', 'atc_session_export', { session: 's1' }, 'session.export'],
])(
  'it sends %s to its own procedure for a token with the transcript scope',
  async (_label, name, args, method) => {
    const served = buildToolScopeCalls('atc_session_get')[0]?.served;

    invariant(served !== undefined, 'no served router');

    const caller = buildStubFleetCaller({ features: served.features, answer: () => ({}) });

    const client = createFleetClient(createFleetRouter({ caller, contract: served.contract }), {
      principal: served.principal,
      scopes: ['transcript'],
    });

    await runTool(client, name, args, { callerSessionID: null }).catch((error: unknown) => error);

    expect(caller.requests.map((request) => request.method)).toStrictEqual([method]);
  },
);

test('it sends a transcript read with no detail to the summary procedure', async () => {
  const served = buildToolScopeCalls('atc_session_get')[0]?.served;

  invariant(served !== undefined, 'no served router');

  const caller = buildStubFleetCaller({ features: served.features, answer: () => ({}) });

  const client = createFleetClient(createFleetRouter({ caller, contract: served.contract }), {
    principal: served.principal,
    scopes: ['read'],
  });

  await runTool(client, 'atc_transcript_read', { session: 's1' }, { callerSessionID: null }).catch(
    (error: unknown) => error,
  );

  expect(caller.requests.map((request) => request.method)).toStrictEqual(['session.read']);
});
