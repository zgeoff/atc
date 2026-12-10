import { expect, test } from 'bun:test';
import { buildMockClaudeResultLine } from '../test-utils/build-mock-claude-result-line';
import { pickResultEnd } from './pick-result-end';

test('it ends a successful result as a result with its structured output and usage', () => {
  const end = pickResultEnd(
    buildMockClaudeResultLine({ result: 'Fixed it.', structured_output: { fixed: true } }),
    {
      priorTotals: undefined,
      isOutputValid: () => true,
      isUsageLimitSeen: false,
      usageLimitPrefixes: [],
    },
  );

  expect(end).toStrictEqual({
    kind: 'result',
    result: 'Fixed it.',
    output: { fixed: true },
    usage: {
      inputTokens: 1000,
      outputTokens: 50,
      cacheReadTokens: 4000,
      cacheWriteTokens: 200,
      costUsd: 0.012,
      turns: 3,
      durationMs: 0,
      models: {
        'model-a': {
          inputTokens: 1000,
          outputTokens: 50,
          cacheReadTokens: 4000,
          cacheWriteTokens: 200,
          costUsd: 0.012,
          turns: null,
          durationMs: 0,
          models: {},
        },
      },
    },
  });
});

test('it ends a successful result with no structured output with a null output', () => {
  const end = pickResultEnd(buildMockClaudeResultLine(), {
    priorTotals: undefined,
    isOutputValid: () => true,
    isUsageLimitSeen: false,
    usageLimitPrefixes: [],
  });

  expect(end).toStrictEqual({
    kind: 'result',
    result: 'Fixed the failing parser test.',
    output: null,
    usage: expect.any(Object),
  });
});

test.each([
  { title: 'no structured output', line: buildMockClaudeResultLine() },
  {
    title: 'a structured output',
    line: buildMockClaudeResultLine({ structured_output: { fixed: 'wrong' } }),
  },
])(
  'it ends a successful result with $title that the output check refuses as an agent error',
  (row) => {
    const end = pickResultEnd(row.line, {
      priorTotals: undefined,
      isOutputValid: () => false,
      isUsageLimitSeen: false,
      usageLimitPrefixes: [],
    });

    expect(end).toStrictEqual({
      kind: 'failed',
      reason: 'agent_error',
      detail: 'the result has no structured output that matches the outputSchema',
      usage: expect.any(Object),
    });
  },
);

test('it caps the result of a result end at 16,384 bytes', () => {
  const end = pickResultEnd(buildMockClaudeResultLine({ result: 'x'.repeat(20_000) }), {
    priorTotals: undefined,
    isOutputValid: () => true,
    isUsageLimitSeen: false,
    usageLimitPrefixes: [],
  });

  expect(end).toStrictEqual({
    kind: 'result',
    result: expect.toSatisfy((result: string) => Buffer.byteLength(result) <= 16_384),
    output: null,
    usage: expect.any(Object),
  });
});

test('it ends a result whose structured output is over 1 MiB as an agent error', () => {
  const end = pickResultEnd(
    buildMockClaudeResultLine({ structured_output: { notes: 'n'.repeat(1024 * 1024) } }),
    {
      priorTotals: undefined,
      isOutputValid: () => true,
      isUsageLimitSeen: false,
      usageLimitPrefixes: [],
    },
  );

  expect(end).toStrictEqual({
    kind: 'failed',
    reason: 'agent_error',
    detail: 'the structured output is larger than 1 MiB',
    usage: expect.any(Object),
  });
});

test.each([
  {
    title: 'an error result',
    text: 'API Error: 500 Internal error',
    isUsageLimitSeen: false,
    reason: 'agent_error',
  },
  {
    title: 'an error result with a usage limit text',
    text: "You've hit your weekly limit · resets 5pm",
    isUsageLimitSeen: false,
    reason: 'usage_limit',
  },
  {
    title: 'an error result after a rejected rate limit event',
    text: 'API Error: 429',
    isUsageLimitSeen: true,
    reason: 'usage_limit',
  },
])('it ends a success result with is_error true that holds $title as $reason', (row) => {
  const end = pickResultEnd(buildMockClaudeResultLine({ is_error: true, result: row.text }), {
    priorTotals: undefined,
    isOutputValid: () => true,
    isUsageLimitSeen: row.isUsageLimitSeen,
    usageLimitPrefixes: ["You've hit your"],
  });

  expect(end).toStrictEqual({
    kind: 'failed',
    reason: row.reason,
    detail: row.text,
    usage: expect.any(Object),
  });
});

test.each([
  {
    subtype: 'error_max_turns',
    errors: ['Reached the maximum number of turns (8)'],
    detail: 'error_max_turns: Reached the maximum number of turns (8)',
  },
  { subtype: 'error_max_budget_usd', errors: [], detail: 'error_max_budget_usd' },
  {
    subtype: 'error_max_structured_output_retries',
    errors: ['Failed to provide valid structured output after 5 attempts'],
    detail:
      'error_max_structured_output_retries: Failed to provide valid structured output after 5 attempts',
  },
] as const)(
  'it ends an $subtype result as an agent error, even after a rejected rate limit',
  (row) => {
    const { result: _, ...totals } = buildMockClaudeResultLine();

    const end = pickResultEnd(
      { ...totals, subtype: row.subtype, is_error: true, errors: [...row.errors] },
      {
        priorTotals: undefined,
        isOutputValid: () => true,
        isUsageLimitSeen: true,
        usageLimitPrefixes: [],
      },
    );

    expect(end).toStrictEqual({
      kind: 'failed',
      reason: 'agent_error',
      detail: row.detail,
      usage: expect.any(Object),
    });
  },
);

test.each([
  { title: 'after a rejected rate limit', isUsageLimitSeen: true, reason: 'usage_limit' },
  { title: 'with no rejected rate limit', isUsageLimitSeen: false, reason: 'agent_error' },
])('it ends an error_during_execution result $title as $reason', (row) => {
  const { result: _, ...totals } = buildMockClaudeResultLine();

  const end = pickResultEnd(
    { ...totals, subtype: 'error_during_execution', is_error: true, errors: [] },
    {
      priorTotals: undefined,
      isOutputValid: () => true,
      isUsageLimitSeen: row.isUsageLimitSeen,
      usageLimitPrefixes: [],
    },
  );

  expect(end).toStrictEqual({
    kind: 'failed',
    reason: row.reason,
    detail: 'error_during_execution',
    usage: expect.any(Object),
  });
});
