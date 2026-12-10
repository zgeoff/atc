import { match } from 'ts-pattern';

export type RecordedClaudeStream = 'result' | 'resumed' | 'max_turns' | 'usage_limit' | 'no_result';

// Cut down from turns recorded against Claude Code 2.1.341 on haiku, with ids and paths replaced.
// The usage limit turn has the recorded line shapes with the limit's text: no live turn hits it.
export function buildRecordedClaudeStream(stream: RecordedClaudeStream): string[] {
  return match(stream)
    .with('result', () => [
      initLine(),
      toolUseLine('StructuredOutput', { answer: 4 }),
      rateLimitLine('allowed'),
      toolResultLine('Structured output provided successfully'),
      resultLine({
        subtype: 'success',
        is_error: false,
        result: '{"answer":4}',
        structured_output: { answer: 4 },
        num_turns: 2,
        total_cost_usd: 0.120988,
        modelUsage: modelUsage({
          inputTokens: 2,
          outputTokens: 52,
          cacheReadInputTokens: 0,
          cacheCreationInputTokens: 120_857,
          costUSD: 0.120988,
        }),
      }),
    ])
    .with('resumed', () => [
      initLine(),
      toolUseLine('StructuredOutput', { answer: 5 }),
      rateLimitLine('allowed'),
      toolResultLine('Structured output provided successfully'),
      resultLine({
        subtype: 'success',
        is_error: false,
        result: '{"answer":5}',
        structured_output: { answer: 5 },
        num_turns: 2,
        total_cost_usd: 0.12729485,
        modelUsage: modelUsage({
          inputTokens: 4,
          outputTokens: 104,
          cacheReadInputTokens: 120_857,
          cacheCreationInputTokens: 120_990,
          costUSD: 0.12729485,
        }),
      }),
    ])
    .with('max_turns', () => [
      initLine(),
      toolUseLine('Read', { file_path: '/work/widgets/notes.txt' }),
      rateLimitLine('allowed'),
      toolResultLine('1\thello'),
      resultLine({
        subtype: 'error_max_turns',
        is_error: true,
        errors: ['Reached maximum number of turns (1)'],
        num_turns: 2,
        total_cost_usd: 0.1210145,
        modelUsage: modelUsage({
          inputTokens: 2,
          outputTokens: 87,
          cacheReadInputTokens: 0,
          cacheCreationInputTokens: 120_796,
          costUSD: 0.1210145,
        }),
      }),
    ])
    .with('usage_limit', () => [
      initLine(),
      rateLimitLine('rejected'),
      resultLine({
        subtype: 'success',
        is_error: true,
        result: "You've hit your weekly limit · resets 5pm",
        num_turns: 1,
        total_cost_usd: 0,
        modelUsage: {},
      }),
    ])
    .with('no_result', () => [initLine(), toolUseLine('Read', { file_path: 'notes.txt' })])
    .exhaustive();
}

const AGENT_SESSION_ID = '0d6f2c4e-7a1b-4c3d-9e8f-1a2b3c4d5e6f';

function initLine(): string {
  return JSON.stringify({
    type: 'system',
    subtype: 'init',
    cwd: '/work/widgets',
    session_id: AGENT_SESSION_ID,
    tools: ['Read', 'StructuredOutput'],
    model: 'claude-haiku-5-5',
    permissionMode: 'auto',
    claude_code_version: '2.1.341',
  });
}

function toolUseLine(name: string, input: Readonly<Record<string, unknown>>): string {
  return JSON.stringify({
    type: 'assistant',
    message: {
      model: 'claude-haiku-5-5',
      type: 'message',
      role: 'assistant',
      content: [{ type: 'tool_use', id: 'toolu_01', name, input, caller: { type: 'direct' } }],
    },
    parent_tool_use_id: null,
    session_id: AGENT_SESSION_ID,
  });
}

function rateLimitLine(status: 'allowed' | 'rejected'): string {
  return JSON.stringify({
    type: 'rate_limit_event',
    rate_limit_info: {
      status,
      rateLimitType: 'seven_day',
      overageStatus: 'rejected',
      isUsingOverage: false,
    },
    session_id: AGENT_SESSION_ID,
  });
}

function toolResultLine(content: string): string {
  return JSON.stringify({
    type: 'user',
    message: {
      role: 'user',
      content: [{ tool_use_id: 'toolu_01', type: 'tool_result', content }],
    },
    session_id: AGENT_SESSION_ID,
  });
}

function resultLine(fields: Readonly<Record<string, unknown>>): string {
  return JSON.stringify({
    type: 'result',
    duration_ms: 1980,
    session_id: AGENT_SESSION_ID,
    terminal_reason: 'completed',
    permission_denials: [],
    ...fields,
  });
}

interface ModelUsage {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheReadInputTokens: number;
  readonly cacheCreationInputTokens: number;
  readonly costUSD: number;
}

function modelUsage(usage: ModelUsage): Record<string, unknown> {
  return {
    'claude-haiku-5-5': {
      ...usage,
      webSearchRequests: 0,
      contextWindow: 1_000_000,
      maxOutputTokens: 128_000,
    },
  };
}
