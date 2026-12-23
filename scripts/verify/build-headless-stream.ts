import { buildMockClaudeResultLine } from '@atc/harness-claude/test-utils/build-mock-claude-result-line';
import { match } from 'ts-pattern';
import type { standInTurns } from './constants.ts';

export type StandInTurn = (typeof standInTurns)[number];

export interface HeadlessStreamInput {
  readonly turn: StandInTurn;
  readonly agentSessionID: string;
  readonly prompt: string;
  readonly unitsBefore: number;
}

export interface HeadlessStream {
  readonly lines: readonly string[];
  readonly result: string | null;
  readonly wakeLines: readonly string[];
  readonly unitsAfterResult: number;
  readonly unitsAfter: number;
}

export function buildHeadlessStream(input: HeadlessStreamInput): HeadlessStream {
  const lines = [
    buildInitLine(input.agentSessionID),
    buildAssistantLine(input.agentSessionID, 'stand-in working'),
  ];

  const units = input.unitsBefore;

  return match(input.turn)
    .with('result', () => ({
      lines,
      result: buildSuccessLine(`GOT:${input.prompt}`, units + 1),
      wakeLines: [],
      unitsAfterResult: units + 1,
      unitsAfter: units + 1,
    }))
    .with('error', () => ({
      lines,
      result: buildErrorLine(units + 1),
      wakeLines: [],
      unitsAfterResult: units + 1,
      unitsAfter: units + 1,
    }))
    .with('no-result', () => ({
      lines,
      result: null,
      wakeLines: [],
      unitsAfterResult: units,
      unitsAfter: units,
    }))
    .with('background', () => ({
      lines,
      result: buildSuccessLine(`GOT:${input.prompt}`, units + 1),
      wakeLines: [
        buildAssistantLine(input.agentSessionID, 'stand-in woke'),
        buildSuccessLine(`WOKE:${input.prompt}`, units + 2),
      ],
      unitsAfterResult: units + 1,
      unitsAfter: units + 2,
    }))
    .exhaustive();
}

function buildInitLine(agentSessionID: string): string {
  return JSON.stringify({
    type: 'system',
    subtype: 'init',
    session_id: agentSessionID,
    model: 'stand-in',
  });
}

function buildAssistantLine(agentSessionID: string, text: string): string {
  return JSON.stringify({
    type: 'assistant',
    message: { role: 'assistant', content: [{ type: 'text', text }] },
    session_id: agentSessionID,
  });
}

function buildSuccessLine(result: string, units: number): string {
  return JSON.stringify(buildMockClaudeResultLine({ result, ...buildTotals(units) }));
}

// Each result reports the agent session's running totals, as real Claude does, so the daemon
// subtracts the previous result's totals and reads each turn's own usage as one unit.
const UNIT = { inputTokens: 100, outputTokens: 10, costUSD: 0.01 };

function buildTotals(units: number) {
  const costUSD = roundCost(UNIT.costUSD * units);

  return {
    num_turns: 1,
    total_cost_usd: costUSD,
    modelUsage: {
      'stand-in': {
        inputTokens: UNIT.inputTokens * units,
        outputTokens: UNIT.outputTokens * units,
        cacheReadInputTokens: 0,
        cacheCreationInputTokens: 0,
        costUSD,
      },
    },
  };
}

// 0.01 times 3 is 0.030000000000000002 in floats.
function roundCost(cost: number): number {
  return Math.round(cost * 1e9) / 1e9;
}

function buildErrorLine(units: number): string {
  const { result: _result, ...totals } = buildMockClaudeResultLine(buildTotals(units));

  return JSON.stringify({
    ...totals,
    subtype: 'error_during_execution',
    is_error: true,
    errors: ['stand-in error'],
  });
}
