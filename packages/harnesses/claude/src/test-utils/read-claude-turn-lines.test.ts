import { expect, test } from 'bun:test';
import { toAgentSessionID } from '@atcx/contract';
import invariant from 'tiny-invariant';
import { buildMockClaudeResultLine } from './build-mock-claude-result-line';
import { readClaudeTurnLines } from './read-claude-turn-lines';

test('it reads the init line as the turn start and the result line as its end', () => {
  const readings = readClaudeTurnLines([
    JSON.stringify({ type: 'system', subtype: 'init', session_id: 'agent-1' }),
    JSON.stringify(buildMockClaudeResultLine({ result: 'done' })),
  ]);

  expect(readings).toStrictEqual([
    { kind: 'started', agentSessionID: toAgentSessionID('agent-1') },
    expect.objectContaining({ kind: 'output' }),
    {
      kind: 'end',
      end: expect.objectContaining({ kind: 'result', result: 'done' }),
      totals: expect.objectContaining({ inputTokens: 1000 }),
    },
  ]);
});

test('it reads the usage of a resumed turn as its totals minus the prior totals', () => {
  const prior = readClaudeTurnLines([JSON.stringify(buildMockClaudeResultLine())]).at(-1);

  invariant(prior?.kind === 'end');

  const readings = readClaudeTurnLines([JSON.stringify(buildMockClaudeResultLine())], prior.totals);

  expect(readings.at(-1)).toStrictEqual({
    kind: 'end',
    end: expect.objectContaining({
      kind: 'result',
      usage: expect.objectContaining({ inputTokens: 0, outputTokens: 0 }),
    }),
    totals: expect.objectContaining({ inputTokens: 1000 }),
  });
});

test('it reads a result after a reset line as a whole conversation, with one reader for both lines', () => {
  const prior = readClaudeTurnLines([JSON.stringify(buildMockClaudeResultLine())]).at(-1);

  invariant(prior?.kind === 'end');

  const readings = readClaudeTurnLines(
    [JSON.stringify({ type: 'conversation_reset' }), JSON.stringify(buildMockClaudeResultLine())],
    prior.totals,
  );

  expect(readings).toStrictEqual([
    { kind: 'reset' },
    expect.objectContaining({ kind: 'output' }),
    {
      kind: 'end',
      end: expect.objectContaining({
        kind: 'result',
        usage: expect.objectContaining({ inputTokens: 1000 }),
      }),
      totals: expect.objectContaining({ inputTokens: 1000 }),
    },
  ]);
});
