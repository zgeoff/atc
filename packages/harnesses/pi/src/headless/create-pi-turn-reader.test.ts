import { expect, test } from 'bun:test';
import { buildMockTurnUsage } from '@atc/plugin-api/test-utils/build-mock-turn-usage';
import { toAgentSessionID } from '@atcx/contract';
import { createPiTurnReader } from './create-pi-turn-reader';

test("it reads the host's start as the turn's agent session", () => {
  const reader = createPiTurnReader();

  expect(reader.readLine('{"kind":"started","conversation":"42"}')).toStrictEqual([
    { kind: 'started', agentSessionID: toAgentSessionID('42') },
  ]);
});

test("it reads an answer as the session's output, one line each", () => {
  const reader = createPiTurnReader();

  expect(reader.readLine('{"kind":"output","text":"The notes hold one line."}')).toStrictEqual([
    { kind: 'output', text: 'The notes hold one line.\r\n' },
  ]);
});

test("it reads the host's end as the turn's end", () => {
  const reader = createPiTurnReader();
  const usage = buildMockTurnUsage();
  const end = { kind: 'result' as const, result: 'Done.', output: null, usage };

  expect(reader.readLine(JSON.stringify({ kind: 'end', end }))).toStrictEqual([
    { kind: 'end', end },
  ]);
});

test.each(['not json', '{"kind":"progress"}', '{"kind":"end","end":{"kind":"unknown"}}'])(
  'it reads nothing from line %s',
  (line) => {
    expect(createPiTurnReader().readLine(line)).toStrictEqual([]);
  },
);
