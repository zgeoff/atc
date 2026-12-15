import { expect, test } from 'bun:test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { SessionStore } from '@atc/plugin-api';
import { toSessionID } from '@atcx/contract';
import type { AssistantMessage, Message } from '@earendil-works/pi-ai';
import type {
  FauxResponseFactory,
  FauxResponseStep,
  RegisterFauxProviderOptions,
} from '@earendil-works/pi-ai/providers/faux';
import {
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
} from '@earendil-works/pi-ai/providers/faux';
import { NodeExecutionEnv } from '@earendil-works/pi-durable/env/node';
import { isRecord } from '@zgeoff/std';
import { registerTestCleanup } from '@zgeoff/testing';
import { createTempDir } from '@zgeoff/testing/fs';
import { createFrameDecoder } from '../frames/create-frame-decoder';
import { PI_DURABLE_VERSION } from '../storage/pi-durable-version';
import { createPiSessionStore } from '../store/create-pi-session-store';
import { startStubStorageBridge } from '../test-utils/start-stub-storage-bridge';
import type { PiTurnInput, PiTurnLine } from '../types';
import { buildPiModels } from './build-pi-models';
import { runPiTurn } from './run-pi-turn';

type CommitCutPoint = 'request' | 'answer';

async function setupTest() {
  const directory = createTempDir('atc-pi-turn-');
  const bridgeSocket = join(directory.path, 'bridge.sock');
  const store = createPiSessionStore({ stateDir: directory.path, idleMs: 60_000 });
  const current = { turn: 1, token: 'token-1' };

  // Counts down the commits; at the one that reaches zero, the connection closes in place of the
  // host's request reaching the store, or of the store's answer reaching the host.
  const cut: { commitsLeft: number; point: CommitCutPoint } = { commitsLeft: 0, point: 'answer' };

  const isCutCommit = (point: CommitCutPoint): boolean => {
    if (cut.point !== point || cut.commitsLeft === 0) {
      return false;
    }

    cut.commitsLeft -= 1;

    return cut.commitsLeft === 0;
  };

  const cuttingStore: SessionStore = {
    ...store,
    openConnection: (firstLine, relay, turns) => {
      const requests = createFrameDecoder();
      const answers = createFrameDecoder();

      return store.openConnection(
        firstLine,
        {
          ...relay,
          onLine: (listener) => {
            relay.onLine((line) => {
              const reading = requests.readPart(line);

              const isCommitRequest =
                reading.kind === 'frame' &&
                isRecord(reading.value) &&
                reading.value['method'] === 'commit';

              if (isCommitRequest && isCutCommit('request')) {
                relay.close();

                return;
              }

              listener(line);
            });
          },
          writeLine: (line) => {
            const reading = answers.readPart(line);

            const isCommitAnswer =
              reading.kind === 'frame' && JSON.stringify(reading.value).includes('"receipts"');

            if (isCommitAnswer && isCutCommit('answer')) {
              relay.close();

              return Promise.resolve();
            }

            return relay.writeLine(line);
          },
        },
        turns,
      );
    },
  };

  const bridge = await startStubStorageBridge(bridgeSocket, cuttingStore, {
    isCurrent: (session, turn, token) =>
      session === toSessionID('s_pi') && turn === current.turn && token === current.token,
  });

  registerTestCleanup(async () => {
    await bridge.stop();
    await store.close();
  });

  // The model answers the last prompt it was asked, however often a cut run asks it again, and
  // counts each time it was asked.
  const asked = { count: 0 };

  const answerLastPrompt: FauxResponseFactory = (context) => {
    const prompt = context.messages.findLast((message) => message.role === 'user');
    const text = typeof prompt?.content === 'string' ? prompt.content : 'a prompt';

    asked.count += 1;

    return fauxAssistantMessage(`Answered: ${text}`);
  };

  return {
    directory: directory.path,
    answerLastPrompt,
    dropConnections: bridge.dropConnections,
    cutCommit: (number: number, point: CommitCutPoint) => {
      cut.commitsLeft = number;
      cut.point = point;
    },
    readTranscript: () => store.readTranscript(toSessionID('s_pi')),
    runTurn: async (
      turn: number,
      responses: FauxResponseStep[],
      input: Partial<PiTurnInput>,
      extras: Pick<RegisterFauxProviderOptions, 'tokensPerSecond' | 'tokenSize'> & {
        readonly outputCapBytes?: number;
      } = {},
    ): Promise<PiTurnLine[]> => {
      const { outputCapBytes, ...pace } = extras;

      current.turn = turn;
      current.token = `token-${turn}`;

      const faux = fauxProvider({
        provider: 'anthropic',
        models: [{ id: 'claude-test', cost: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 } }],
        ...pace,
      });

      faux.setResponses(responses);

      const lines: PiTurnLine[] = [];

      await runPiTurn({
        input: {
          prompt: 'Fix the failing parser test.',
          model: 'anthropic/claude-test',
          thinking: null,
          tools: ['read', 'write', 'edit', 'bash'],
          skills: [],
          outputSchema: null,
          abortUnfinished: false,
          ...input,
        },
        cwd: directory.path,
        hello: {
          kind: 'pi-storage',
          session: 's_pi',
          turn,
          token: `token-${turn}`,
          piDurable: PI_DURABLE_VERSION,
        },
        bridgeSocket,
        models: buildPiModels([faux.provider], {}),
        createEnv: (cwd) => new NodeExecutionEnv({ cwd }),
        writeLine: (line) => {
          lines.push(line);
        },
        ...(outputCapBytes === undefined ? {} : { outputCapBytes }),
      });

      return lines;
    },
  };
}

test('it runs a turn to a result with the answer and its usage', async () => {
  const ctx = await setupTest();
  const lines = await ctx.runTurn(1, [fauxAssistantMessage('The parser test passes now.')], {});

  expect(lines).toStrictEqual([
    { kind: 'started', conversation: expect.any(String) },
    { kind: 'output', text: 'The parser test passes now.\n' },
    {
      kind: 'end',
      end: {
        kind: 'result',
        result: 'The parser test passes now.',
        output: null,
        usage: {
          inputTokens: expect.any(Number),
          outputTokens: 7,
          cacheReadTokens: expect.any(Number),
          cacheWriteTokens: expect.any(Number),
          costUsd: expect.any(Number),
          turns: 1,
          durationMs: 0,
          models: { 'anthropic/claude-test': expect.objectContaining({ outputTokens: 7 }) },
        },
      },
    },
  ]);
});

test('it ends a turn with the outcome the model reported through the outcome tool', async () => {
  const ctx = await setupTest();

  const outcome = { verdict: 'pass', checks: { parser: true, lexer: false } };

  const lines = await ctx.runTurn(
    1,
    [
      fauxAssistantMessage(fauxToolCall('report_outcome', outcome), { stopReason: 'toolUse' }),
      fauxAssistantMessage('Reported.'),
    ],
    {
      outputSchema: {
        type: 'object',
        properties: {
          verdict: { type: 'string' },
          checks: {
            type: 'object',
            properties: { parser: { type: 'boolean' }, lexer: { type: 'boolean' } },
            required: ['parser', 'lexer'],
          },
        },
        required: ['verdict', 'checks'],
      },
    },
  );

  expect(lines.at(-1)).toStrictEqual({
    kind: 'end',
    end: expect.objectContaining({ kind: 'result', output: outcome }),
  });
});

test('it prints an answer in pieces as it streams, and ends its line once it lands', async () => {
  const ctx = await setupTest();

  const answer = 'The parser test passes now, and the lexer test still fails on a tab.';

  const lines = await ctx.runTurn(
    1,
    [fauxAssistantMessage(answer)],
    {},
    {
      tokensPerSecond: 40,
      tokenSize: { min: 4, max: 4 },
    },
  );

  const outputs = lines.flatMap((line) => (line.kind === 'output' ? [line.text] : []));

  expect({ pieces: outputs.length > 1, text: outputs.join('') }).toStrictEqual({
    pieces: true,
    text: `${answer}\n`,
  });
});

test('it cuts the result of a long answer to 16,384 bytes', async () => {
  const ctx = await setupTest();
  const lines = await ctx.runTurn(1, [fauxAssistantMessage('n'.repeat(17_000))], {});

  expect(lines.at(-1)).toStrictEqual({
    kind: 'end',
    end: expect.objectContaining({
      kind: 'result',
      result: expect.toSatisfy((result: string) => Buffer.byteLength(result) <= 16_384),
    }),
  });
});

test('it fails a turn whose outcome is larger than the output cap', async () => {
  const ctx = await setupTest();

  const call = fauxToolCall('report_outcome', { notes: 'n'.repeat(2048) });

  const lines = await ctx.runTurn(
    1,
    [fauxAssistantMessage(call, { stopReason: 'toolUse' }), fauxAssistantMessage('Reported.')],
    {
      outputSchema: {
        type: 'object',
        properties: { notes: { type: 'string' } },
        required: ['notes'],
      },
    },
    { outputCapBytes: 1024 },
  );

  expect(lines.at(-1)).toStrictEqual({
    kind: 'end',
    end: {
      kind: 'failed',
      reason: 'agent_error',
      detail: 'the structured output is larger than 1024 bytes',
      usage: expect.any(Object),
    },
  });
});

test('it fails a turn with an outputSchema whose run never reported an outcome', async () => {
  const ctx = await setupTest();

  const lines = await ctx.runTurn(1, [fauxAssistantMessage('All done.')], {
    outputSchema: { type: 'object', properties: { verdict: { type: 'string' } } },
  });

  expect(lines.at(-1)).toStrictEqual({
    kind: 'end',
    end: {
      kind: 'failed',
      reason: 'agent_error',
      detail: 'the run answered without calling report_outcome',
      usage: expect.any(Object),
    },
  });
});

test('it fails a turn whose own run never reported an outcome, though the cut run it carried on did', async () => {
  const ctx = await setupTest();

  const asked = Promise.withResolvers<void>();

  const outputSchema = {
    type: 'object',
    properties: { verdict: { type: 'string' } },
    required: ['verdict'],
  } as const;

  const cut = ctx.runTurn(
    1,
    [
      () => {
        asked.resolve();

        return new Promise<AssistantMessage>(() => {});
      },
    ],
    { prompt: 'Review the notes.', outputSchema },
  );

  await asked.promise;

  ctx.dropConnections();

  await Promise.allSettled([cut]);

  const call = fauxToolCall('report_outcome', { verdict: 'pass' });

  const lines = await ctx.runTurn(
    2,
    [fauxAssistantMessage(call, { stopReason: 'toolUse' }), fauxAssistantMessage('All done.')],
    { prompt: 'Count the notes.', outputSchema },
  );

  expect(lines.at(-1)).toStrictEqual({
    kind: 'end',
    end: {
      kind: 'failed',
      reason: 'agent_error',
      detail: 'the run answered without calling report_outcome',
      usage: expect.any(Object),
    },
  });
});

test("it lists the turn's skills in the model's prompt", async () => {
  const ctx = await setupTest();

  const skills = join(ctx.directory, 'atc-skills', 'skills');
  const prompts: Message[][] = [];

  mkdirSync(join(skills, 'release-notes'), { recursive: true });

  writeFileSync(
    join(skills, 'release-notes', 'SKILL.md'),
    '---\nname: release-notes\ndescription: Writes the release notes.\n---\nWrite the notes.\n',
  );

  await ctx.runTurn(
    1,
    [
      (context) => {
        prompts.push(context.messages);

        return fauxAssistantMessage('Done.');
      },
    ],
    { skills: [skills] },
  );

  expect(JSON.stringify(prompts)).toContain('Writes the release notes.');
});

test('it aborts the run a stopped turn left, so the next turn answers only its own prompt', async () => {
  const ctx = await setupTest();

  const asked = Promise.withResolvers<void>();

  const cut = ctx.runTurn(
    1,
    [
      () => {
        asked.resolve();

        return new Promise<AssistantMessage>(() => {});
      },
    ],
    { prompt: 'Write the notes.' },
  );

  await asked.promise;

  ctx.dropConnections();

  const settled = await Promise.allSettled([cut]);

  const lines = await ctx.runTurn(2, [fauxAssistantMessage('The notes hold one line.')], {
    prompt: 'Count the lines of the notes.',
    abortUnfinished: true,
  });

  expect({ cut: settled[0].status, end: lines.at(-1) }).toStrictEqual({
    cut: 'rejected',
    end: {
      kind: 'end',
      end: expect.objectContaining({ kind: 'result', result: 'The notes hold one line.' }),
    },
  });
});

// A kill of the daemon or the host inside a commit closes the connection between the commit's
// request and its answer, before or after the store ran it. The store keeps each stored message
// whole, and the cut turn's exchange whole or not at all.
test.each([
  [1, 'request', []],
  [1, 'answer', []],
  [2, 'request', []],
  [2, 'answer', []],
  [3, 'request', []],
  [3, 'answer', ['Write the notes.', 'Answered: Write the notes.']],
  [4, 'request', ['Write the notes.', 'Answered: Write the notes.']],
  [4, 'answer', ['Write the notes.', 'Answered: Write the notes.']],
] satisfies [number, CommitCutPoint, string[]][])(
  'it carries on after the connection closed at commit %i before its %s passed, keeping %j of the cut turn',
  async (commit, point, kept) => {
    const ctx = await setupTest();

    const answer = ctx.answerLastPrompt;

    ctx.cutCommit(commit, point);

    const cut = await Promise.allSettled([
      ctx.runTurn(1, [answer, answer], { prompt: 'Write the notes.' }),
    ]);

    const lines = await ctx.runTurn(2, [answer, answer], {
      prompt: 'Count the lines of the notes.',
    });

    const rows = await ctx.readTranscript();

    expect({
      cut: cut[0].status,
      end: lines.at(-1),
      rows: rows.map((row) => ({ blocks: row.blocks, truncated: row.truncated })),
    }).toStrictEqual({
      cut: 'rejected',
      end: {
        kind: 'end',
        end: expect.objectContaining({
          kind: 'result',
          result: 'Answered: Count the lines of the notes.',
        }),
      },
      rows: [
        ...kept,
        'Count the lines of the notes.',
        'Answered: Count the lines of the notes.',
      ].map((text) => ({ blocks: [{ type: 'text', text }], truncated: false })),
    });
  },
);
