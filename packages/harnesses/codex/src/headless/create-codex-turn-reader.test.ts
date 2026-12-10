import { expect, test } from 'bun:test';
import { toAgentSessionID } from '@atcx/contract';
import type { JsonSchema, TurnUsage } from '@atcx/contract';
import { buildRecordedCodexStream } from '../test-utils/build-recorded-codex-stream';
import { createCodexTurnReader } from './create-codex-turn-reader';

function setupTest() {
  return {
    readStream: (lines: readonly string[], outputSchema?: JsonSchema, priorTotals?: TurnUsage) => {
      const reader = createCodexTurnReader({
        ...(outputSchema === undefined ? {} : { outputSchema }),
        ...(priorTotals === undefined ? {} : { priorTotals }),
      });

      return lines.flatMap((line) => reader.readLine(line));
    },
    readExitAfter: (lines: readonly string[]) => {
      const reader = createCodexTurnReader({});

      for (const line of lines) {
        reader.readLine(line);
      }

      return reader.readExit();
    },
  };
}

test('it reads a recorded first turn as its thread, its message, and a result end with the parsed output and usage', () => {
  const ctx = setupTest();

  const readings = ctx.readStream(buildRecordedCodexStream('result'), {
    type: 'object',
    properties: { answer: { type: 'string' }, count: { type: 'integer' } },
    required: ['answer', 'count'],
    additionalProperties: false,
  });

  const usage = {
    inputTokens: 20_139,
    outputTokens: 19,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    costUsd: null,
    turns: null,
    durationMs: 0,
    models: {},
  };

  expect(readings).toStrictEqual([
    {
      kind: 'started',
      agentSessionID: toAgentSessionID('0c1d2e3f-4a5b-4c6d-8e9f-a0b1c2d3e4f5'),
    },
    { kind: 'output', text: '{"answer":"hello","count":7}\r\n' },
    {
      kind: 'end',
      end: {
        kind: 'result',
        result: '{"answer":"hello","count":7}',
        output: { answer: 'hello', count: 7 },
        usage,
      },
      totals: usage,
    },
  ]);
});

test('it reports the usage of a recorded resumed turn as the thread totals minus the totals of the turn before, with cached tokens out of the input', () => {
  const ctx = setupTest();

  const readings = ctx.readStream(buildRecordedCodexStream('resumed'), undefined, {
    inputTokens: 20_139,
    outputTokens: 19,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    costUsd: null,
    turns: null,
    durationMs: 0,
    models: {},
  });

  expect(readings.at(-1)).toStrictEqual({
    kind: 'end',
    end: {
      kind: 'result',
      result: '{"answer":"again","count":8}',
      output: null,
      usage: {
        inputTokens: 79,
        outputTokens: 19,
        cacheReadTokens: 20_096,
        cacheWriteTokens: 0,
        costUsd: null,
        turns: null,
        durationMs: 0,
        models: {},
      },
    },
    totals: {
      inputTokens: 20_218,
      outputTokens: 38,
      cacheReadTokens: 20_096,
      cacheWriteTokens: 0,
      costUsd: null,
      turns: null,
      durationMs: 0,
      models: {},
    },
  });
});

test('it reports the whole totals as the usage when they fall below the prior totals', () => {
  const ctx = setupTest();

  const readings = ctx.readStream(buildRecordedCodexStream('result'), undefined, {
    inputTokens: 90_000,
    outputTokens: 900,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    costUsd: null,
    turns: null,
    durationMs: 0,
    models: {},
  });

  expect(readings.at(-1)).toMatchObject({
    end: { usage: { inputTokens: 20_139, outputTokens: 19 } },
  });
});

test('it reads a recorded turn that ran a command as each message and command on the screen, with the last message as the result', () => {
  const ctx = setupTest();
  const readings = ctx.readStream(buildRecordedCodexStream('command'));

  expect(readings.slice(1)).toStrictEqual([
    { kind: 'output', text: 'I’ll read `notes.txt`.\n\r\n' },
    { kind: 'output', text: "$ /bin/sh -lc 'cat notes.txt'\r\n" },
    { kind: 'output', text: 'It says “hello.”\r\n' },
    {
      kind: 'end',
      end: {
        kind: 'result',
        result: 'It says “hello.”',
        output: null,
        usage: expect.any(Object),
      },
      totals: expect.any(Object),
    },
  ]);
});

test("it ends a recorded turn whose last message the turn's schema refuses as an agent error", () => {
  const ctx = setupTest();

  const readings = ctx.readStream(buildRecordedCodexStream('result'), {
    type: 'object',
    properties: { answer: { type: 'boolean' } },
    required: ['answer'],
  });

  expect(readings.at(-1)).toStrictEqual({
    kind: 'end',
    end: {
      kind: 'failed',
      reason: 'agent_error',
      detail: 'the last agent message is no JSON that matches the outputSchema',
      usage: expect.any(Object),
    },
    totals: expect.any(Object),
  });
});

test('it ends a recorded turn under a schema whose last message is no JSON as an agent error', () => {
  const ctx = setupTest();
  const readings = ctx.readStream(buildRecordedCodexStream('command'), { type: 'object' });

  expect(readings.at(-1)).toMatchObject({
    end: {
      kind: 'failed',
      reason: 'agent_error',
      detail: 'the last agent message is no JSON that matches the outputSchema',
    },
  });
});

test('it ends a recorded failed turn as an agent error with its message and no usage', () => {
  const ctx = setupTest();
  const readings = ctx.readStream(buildRecordedCodexStream('failed'));

  expect(readings.at(-1)).toStrictEqual({
    kind: 'end',
    end: {
      kind: 'failed',
      reason: 'agent_error',
      detail: "The 'no-such-model' model is not supported when using Codex with a ChatGPT account.",
      usage: null,
    },
  });
});

test('it ends a turn that failed on the usage limit as usage_limit', () => {
  const ctx = setupTest();
  const readings = ctx.readStream(buildRecordedCodexStream('usage_limit'));

  expect(readings.at(-1)).toStrictEqual({
    kind: 'end',
    end: {
      kind: 'failed',
      reason: 'usage_limit',
      detail:
        "You've hit your usage limit. Visit https://chatgpt.com/settings/usage to purchase more credits",
      usage: null,
    },
  });
});

test('it reads no end from a recorded turn whose stream stopped before its end', () => {
  const ctx = setupTest();
  const readings = ctx.readStream(buildRecordedCodexStream('no_result'));

  expect(readings).toStrictEqual([
    {
      kind: 'started',
      agentSessionID: toAgentSessionID('0c1d2e3f-4a5b-4c6d-8e9f-a0b1c2d3e4f5'),
    },
  ]);
});

test('it implies no end for a turn whose process exits before its end', () => {
  const ctx = setupTest();

  expect(ctx.readExitAfter(buildRecordedCodexStream('no_result'))).toBeNull();
});
