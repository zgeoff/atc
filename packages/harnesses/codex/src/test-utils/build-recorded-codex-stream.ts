import { match } from 'ts-pattern';

export type RecordedCodexStream =
  | 'result'
  | 'resumed'
  | 'command'
  | 'failed'
  | 'usage_limit'
  | 'no_result';

const THREAD_ID = '0c1d2e3f-4a5b-4c6d-8e9f-a0b1c2d3e4f5';

const USAGE_LIMIT_MESSAGE =
  "You've hit your usage limit. Visit https://chatgpt.com/settings/usage to purchase more credits";

// Cut down from `codex exec --json` turns recorded against codex-cli 0.172.0, with ids, paths and
// request ids replaced. The usage limit turn has the recorded failure's line shapes with the
// limit's text: no live turn hits it.
export function buildRecordedCodexStream(stream: RecordedCodexStream): string[] {
  return match(stream)
    .with('result', () => [
      line({ type: 'thread.started', thread_id: THREAD_ID }),
      configNoticeLine('item_0'),
      line({ type: 'turn.started' }),
      agentMessageLine('item_1', '{"answer":"hello","count":7}'),
      completedLine({ input: 20_139, cached: 0, output: 19 }),
    ])
    .with('resumed', () => [
      line({ type: 'thread.started', thread_id: THREAD_ID }),
      line({ type: 'turn.started' }),
      agentMessageLine('item_2', '{"answer":"again","count":8}'),
      completedLine({ input: 40_314, cached: 20_096, output: 38 }),
    ])
    .with('command', () => [
      line({ type: 'thread.started', thread_id: THREAD_ID }),
      line({ type: 'turn.started' }),
      agentMessageLine('item_2', 'I’ll read `notes.txt`.\n'),
      line({
        type: 'item.started',
        item: {
          id: 'item_3',
          type: 'command_execution',
          command: "/bin/sh -lc 'cat notes.txt'",
          aggregated_output: '',
          exit_code: null,
          status: 'in_progress',
        },
      }),
      line({
        type: 'item.completed',
        item: {
          id: 'item_3',
          type: 'command_execution',
          command: "/bin/sh -lc 'cat notes.txt'",
          aggregated_output: 'hello\n',
          exit_code: 0,
          status: 'completed',
        },
      }),
      agentMessageLine('item_4', 'It says “hello.”'),
      completedLine({ input: 40_355, cached: 32_384, output: 52 }),
    ])
    .with('failed', () => [
      line({ type: 'thread.started', thread_id: THREAD_ID }),
      line({ type: 'turn.started' }),
      line({
        type: 'error',
        message:
          "The 'no-such-model' model is not supported when using Codex with a ChatGPT account.",
      }),
      line({
        type: 'turn.failed',
        error: {
          message:
            "The 'no-such-model' model is not supported when using Codex with a ChatGPT account.",
        },
      }),
    ])
    .with('usage_limit', () => [
      line({ type: 'thread.started', thread_id: THREAD_ID }),
      line({ type: 'turn.started' }),
      line({ type: 'error', message: USAGE_LIMIT_MESSAGE }),
      line({ type: 'turn.failed', error: { message: USAGE_LIMIT_MESSAGE } }),
    ])
    .with('no_result', () => [
      line({ type: 'thread.started', thread_id: THREAD_ID }),
      line({ type: 'turn.started' }),
      line({
        type: 'error',
        message: 'Reconnecting... 1/5 (stream disconnected before completion)',
      }),
    ])
    .exhaustive();
}

function line(value: unknown): string {
  return JSON.stringify(value);
}

function configNoticeLine(id: string): string {
  return line({
    type: 'item.completed',
    item: { id, type: 'error', message: '`[features].multi_agent` is deprecated.' },
  });
}

function agentMessageLine(id: string, text: string): string {
  return line({ type: 'item.completed', item: { id, type: 'agent_message', text } });
}

interface RecordedTokens {
  readonly input: number;
  readonly cached: number;
  readonly output: number;
}

function completedLine(tokens: RecordedTokens): string {
  return line({
    type: 'turn.completed',
    usage: {
      input_tokens: tokens.input,
      cached_input_tokens: tokens.cached,
      cache_write_input_tokens: 0,
      output_tokens: tokens.output,
      reasoning_output_tokens: 0,
    },
  });
}
