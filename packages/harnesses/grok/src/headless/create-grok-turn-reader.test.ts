import { expect, test } from 'bun:test';
import { toAgentSessionID } from '@atcx/contract';
import type { JsonSchema } from '@atcx/contract';
import { createGrokTurnReader } from './create-grok-turn-reader';

function setupTest() {
  return {
    readStream: (lines: readonly string[], outputSchema?: JsonSchema) => {
      const request = outputSchema === undefined ? {} : { outputSchema };
      const reader = createGrokTurnReader(request);

      return lines.flatMap((line) => reader.readLine(line));
    },
    readExitAfter: (lines: readonly string[]) => {
      const reader = createGrokTurnReader({});

      for (const line of lines) {
        reader.readLine(line);
      }

      return reader.readExit();
    },
  };
}

test('it reads a turn as its agent session, its output, and a result end with the structured output and usage', () => {
  const ctx = setupTest();

  const readings = ctx.readStream([
    '{"type":"system","subtype":"init","session_id":"019a5b3c-7d1e-7f20-8a4b-2c6d8e0f1a3b","apiKeySource":"user","model":"grok-4.6","cwd":"/work/widgets","permissionMode":"default","tools":["read_file","run_terminal_cmd"],"slash_commands":[],"mcp_servers":[],"skills":[],"uuid":"u-1"}',
    '{"type":"assistant","message":{"id":"msg_0","type":"message","role":"assistant","model":"grok-4.6","content":[{"type":"text","text":"Reading the notes."},{"type":"tool_use","id":"call_1","name":"read_file","input":{"path":"notes.txt"}}],"stop_reason":"tool_use","stop_sequence":null,"usage":{}},"parent_tool_use_id":null,"session_id":"019a5b3c-7d1e-7f20-8a4b-2c6d8e0f1a3b","uuid":"u-2"}',
    '{"type":"user","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"call_1","content":"three widgets","is_error":false}]},"parent_tool_use_id":null,"session_id":"019a5b3c-7d1e-7f20-8a4b-2c6d8e0f1a3b","uuid":"u-3"}',
    String.raw`{"type":"result","subtype":"success","is_error":false,"duration_ms":4210,"duration_api_ms":3900,"num_turns":2,"result":"{\"count\":3}","stop_reason":"end_turn","total_cost_usd":0.0127,"usage":{"input_tokens":812,"output_tokens":210,"cache_read_input_tokens":4100,"cache_creation_input_tokens":0,"server_tool_use":{"web_search_requests":0}},"modelUsage":{"grok-4.6":{"inputTokens":812,"outputTokens":210,"cacheReadInputTokens":4100,"modelCalls":2,"costUSD":0.0127,"webSearchRequests":0}},"structured_output":{"count":3},"session_id":"019a5b3c-7d1e-7f20-8a4b-2c6d8e0f1a3b","uuid":"u-4"}`,
  ]);

  const usage = {
    inputTokens: 812,
    outputTokens: 210,
    cacheReadTokens: 4100,
    cacheWriteTokens: 0,
    costUsd: 0.0127,
    turns: 2,
    durationMs: 0,
    models: {
      'grok-4.6': {
        inputTokens: 812,
        outputTokens: 210,
        cacheReadTokens: 4100,
        cacheWriteTokens: 0,
        costUsd: 0.0127,
        turns: null,
        durationMs: 0,
        models: {},
      },
    },
  };

  expect(readings).toStrictEqual([
    {
      kind: 'started',
      agentSessionID: toAgentSessionID('019a5b3c-7d1e-7f20-8a4b-2c6d8e0f1a3b'),
    },
    { kind: 'output', text: 'Reading the notes.\r\n⚙ read_file {"path":"notes.txt"}\r\n' },
    { kind: 'output', text: '— headless turn done: {"count":3}\r\n' },
    {
      kind: 'end',
      end: { kind: 'result', result: '{"count":3}', output: { count: 3 }, usage },
    },
  ]);
});

test('it reads a cost of 0 as no cost, for the turn and for each model', () => {
  const ctx = setupTest();

  const readings = ctx.readStream([
    '{"type":"result","subtype":"success","is_error":false,"duration_ms":1800,"duration_api_ms":1500,"num_turns":1,"result":"ok","stop_reason":"end_turn","total_cost_usd":0.0,"usage":{"input_tokens":40,"output_tokens":2,"cache_read_input_tokens":0,"cache_creation_input_tokens":0,"server_tool_use":{"web_search_requests":0}},"modelUsage":{"grok-4.6":{"inputTokens":40,"outputTokens":2,"cacheReadInputTokens":0,"modelCalls":1,"costUSD":0.0}},"session_id":"019a5b3c-7d1e-7f20-8a4b-2c6d8e0f1a3b","uuid":"u-1"}',
  ]);

  expect(readings).toStrictEqual([
    { kind: 'output', text: '— headless turn done: ok\r\n' },
    {
      kind: 'end',
      end: {
        kind: 'result',
        result: 'ok',
        output: null,
        usage: {
          inputTokens: 40,
          outputTokens: 2,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          costUsd: null,
          turns: 1,
          durationMs: 0,
          models: {
            'grok-4.6': {
              inputTokens: 40,
              outputTokens: 2,
              cacheReadTokens: 0,
              cacheWriteTokens: 0,
              costUsd: null,
              turns: null,
              durationMs: 0,
              models: {},
            },
          },
        },
      },
    },
  ]);
});

test('it ends a recorded turn that ran signed out as an agent error, with no agent session', () => {
  const ctx = setupTest();

  // Recorded against grok 1.0.92 on a host with no Grok sign-in, with the line ids replaced.
  const readings = ctx.readStream([
    '{"type":"system","subtype":"init","session_id":"","apiKeySource":"user","model":"unknown","cwd":"","permissionMode":"default","tools":[],"slash_commands":[],"mcp_servers":[],"skills":[],"uuid":"u-1"}',
    '{"type":"result","subtype":"error_during_execution","is_error":true,"duration_ms":0,"duration_api_ms":0,"num_turns":0,"stop_reason":null,"total_cost_usd":0.0,"usage":{"input_tokens":0,"output_tokens":0,"cache_read_input_tokens":0,"cache_creation_input_tokens":0,"server_tool_use":{"web_search_requests":0}},"modelUsage":{},"errors":["Not signed in. To authenticate without a browser, run:\\n  grok login --device-code\\n\\nAlternatively, set the XAI_API_KEY environment variable or run `grok login` on a machine with a browser."],"session_id":"","uuid":"u-2"}',
  ]);

  expect(readings).toStrictEqual([
    { kind: 'output', text: '— headless turn stopped: error_during_execution\r\n' },
    {
      kind: 'end',
      end: {
        kind: 'failed',
        reason: 'agent_error',
        detail:
          'error_during_execution: Not signed in. To authenticate without a browser, run:\n  grok login --device-code\n\nAlternatively, set the XAI_API_KEY environment variable or run `grok login` on a machine with a browser.',
        usage: {
          inputTokens: 0,
          outputTokens: 0,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          costUsd: null,
          turns: 0,
          durationMs: 0,
          models: {},
        },
      },
    },
  ]);
});

test.each([
  [
    'error_max_turns',
    '["Reached maximum number of turns (1)"]',
    'error_max_turns: Reached maximum number of turns (1)',
  ],
  ['error_max_structured_output_retries', '[]', 'error_max_structured_output_retries'],
  ['error_during_execution', '["cancelled"]', 'error_during_execution: cancelled'],
])('it ends a turn whose result has subtype %s as an agent error', (subtype, errors, detail) => {
  const ctx = setupTest();

  const readings = ctx.readStream([
    `{"type":"result","subtype":"${subtype}","is_error":true,"duration_ms":900,"duration_api_ms":800,"num_turns":1,"stop_reason":null,"total_cost_usd":0.0031,"usage":{"input_tokens":120,"output_tokens":8,"cache_read_input_tokens":0,"cache_creation_input_tokens":0},"modelUsage":{"grok-4.6":{"inputTokens":120,"outputTokens":8,"cacheReadInputTokens":0,"costUSD":0.0031}},"errors":${errors},"session_id":"019a5b3c-7d1e-7f20-8a4b-2c6d8e0f1a3b","uuid":"u-1"}`,
  ]);

  expect(readings).toStrictEqual([
    { kind: 'output', text: `— headless turn stopped: ${subtype}\r\n` },
    {
      kind: 'end',
      end: {
        kind: 'failed',
        reason: 'agent_error',
        detail,
        usage: {
          inputTokens: 120,
          outputTokens: 8,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          costUsd: 0.0031,
          turns: 1,
          durationMs: 0,
          models: {
            'grok-4.6': {
              inputTokens: 120,
              outputTokens: 8,
              cacheReadTokens: 0,
              cacheWriteTokens: 0,
              costUsd: 0.0031,
              turns: null,
              durationMs: 0,
              models: {},
            },
          },
        },
      },
    },
  ]);
});

test("it ends a success result whose structured output the turn's schema refuses as an agent error", () => {
  const ctx = setupTest();

  const readings = ctx.readStream(
    [
      '{"type":"result","subtype":"success","is_error":false,"num_turns":1,"result":"three","total_cost_usd":0.0,"modelUsage":{},"structured_output":{"count":"three"},"session_id":"019a5b3c-7d1e-7f20-8a4b-2c6d8e0f1a3b"}',
    ],
    { type: 'object', properties: { count: { type: 'number' } }, required: ['count'] },
  );

  expect(readings).toStrictEqual([
    { kind: 'output', text: '— headless turn done: three\r\n' },
    {
      kind: 'end',
      end: {
        kind: 'failed',
        reason: 'agent_error',
        detail: 'the result has no structured output that matches the outputSchema',
        usage: {
          inputTokens: 0,
          outputTokens: 0,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          costUsd: null,
          turns: 1,
          durationMs: 0,
          models: {},
        },
      },
    },
  ]);
});

test('it ends a success result that is an error as an agent error with its result as the detail', () => {
  const ctx = setupTest();

  const readings = ctx.readStream([
    '{"type":"result","subtype":"success","is_error":true,"num_turns":1,"result":"the model refused the request","total_cost_usd":0.0,"modelUsage":{},"session_id":"019a5b3c-7d1e-7f20-8a4b-2c6d8e0f1a3b"}',
  ]);

  expect(readings).toStrictEqual([
    { kind: 'output', text: '— headless turn stopped: the model refused the request\r\n' },
    {
      kind: 'end',
      end: {
        kind: 'failed',
        reason: 'agent_error',
        detail: 'the model refused the request',
        usage: {
          inputTokens: 0,
          outputTokens: 0,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          costUsd: null,
          turns: 1,
          durationMs: 0,
          models: {},
        },
      },
    },
  ]);
});

test('it reports no end for a stream that exits with no result', () => {
  const ctx = setupTest();

  const end = ctx.readExitAfter([
    '{"type":"system","subtype":"init","session_id":"019a5b3c-7d1e-7f20-8a4b-2c6d8e0f1a3b","model":"grok-4.6"}',
  ]);

  expect(end).toBeNull();
});
