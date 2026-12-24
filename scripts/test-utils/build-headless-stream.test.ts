import { expect, test } from 'bun:test';
import { readClaudeTurnLines } from '@atc/harness-claude/test-utils/read-claude-turn-lines';
import { toAgentSessionID } from '@atcx/contract';
import invariant from 'tiny-invariant';
import { buildHeadlessStream } from './build-headless-stream.ts';

test.each([
  { turn: 'result', end: { kind: 'result', result: 'GOT:check the hangar' }, unitsAfter: 1 },
  { turn: 'error', end: { kind: 'failed', reason: 'agent_error' }, unitsAfter: 1 },
  { turn: 'background', end: { kind: 'result', result: 'GOT:check the hangar' }, unitsAfter: 2 },
] as const)(
  'it ends a $turn turn with a $end.kind its reader reads, after $unitsAfter units',
  (row) => {
    const stream = buildHeadlessStream({
      turn: row.turn,
      agentSessionID: 'fake-s-1',
      prompt: 'check the hangar',
      unitsBefore: 0,
    });

    invariant(stream.result !== null);

    const readings = readClaudeTurnLines([...stream.lines, stream.result]);

    expect({
      first: readings[0],
      last: readings.at(-1),
      unitsAfter: stream.unitsAfter,
    }).toStrictEqual({
      first: { kind: 'started', agentSessionID: toAgentSessionID('fake-s-1') },
      last: {
        kind: 'end',
        end: expect.objectContaining(row.end),
        totals: expect.objectContaining({ inputTokens: 100, outputTokens: 10 }),
      },
      unitsAfter: row.unitsAfter,
    });
  },
);

test('it writes no result for a no-result turn, and adds no units', () => {
  const stream = buildHeadlessStream({
    turn: 'no-result',
    agentSessionID: 'fake-s-1',
    prompt: 'check the hangar',
    unitsBefore: 3,
  });

  expect({
    readings: readClaudeTurnLines(stream.lines),
    result: stream.result,
    unitsAfter: stream.unitsAfter,
  }).toStrictEqual({
    readings: [
      { kind: 'started', agentSessionID: toAgentSessionID('fake-s-1') },
      { kind: 'output', text: expect.stringContaining('stand-in working') },
    ],
    result: null,
    unitsAfter: 3,
  });
});

test("it gives a background turn's wake a second result after the first", () => {
  const stream = buildHeadlessStream({
    turn: 'background',
    agentSessionID: 'fake-s-1',
    prompt: 'check the hangar',
    unitsBefore: 0,
  });

  invariant(stream.result !== null);

  expect({
    end: readClaudeTurnLines([stream.result, ...stream.wakeLines]).at(-1),
    unitsAfterResult: stream.unitsAfterResult,
  }).toStrictEqual({
    end: {
      kind: 'end',
      end: expect.objectContaining({ kind: 'result', result: 'WOKE:check the hangar' }),
      totals: expect.objectContaining({ inputTokens: 200, outputTokens: 20 }),
    },
    unitsAfterResult: 1,
  });
});

test("it reports running totals, so a later turn's usage reads as one unit", () => {
  const first = buildHeadlessStream({
    turn: 'result',
    agentSessionID: 'fake-s-1',
    prompt: 'one',
    unitsBefore: 0,
  });

  const second = buildHeadlessStream({
    turn: 'result',
    agentSessionID: 'fake-s-1',
    prompt: 'two',
    unitsBefore: first.unitsAfter,
  });

  invariant(first.result !== null && second.result !== null);

  const firstEnd = readClaudeTurnLines([first.result]).at(-1);

  invariant(firstEnd?.kind === 'end');

  const secondEnd = readClaudeTurnLines([second.result], firstEnd.totals).at(-1);

  invariant(secondEnd?.kind === 'end');

  expect(secondEnd.end).toStrictEqual({
    kind: 'result',
    result: 'GOT:two',
    output: null,
    usage: {
      inputTokens: 100,
      outputTokens: 10,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      costUsd: 0.01,
      turns: 1,
      durationMs: 0,
      models: {
        'stand-in': {
          inputTokens: 100,
          outputTokens: 10,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          costUsd: 0.01,
          turns: null,
          durationMs: 0,
          models: {},
        },
      },
    },
  });
});
