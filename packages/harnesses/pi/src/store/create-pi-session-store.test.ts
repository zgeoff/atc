import { expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { openBridgeLineSocket } from '@atc/protocol/session';
import { toSessionID } from '@atcx/contract';
import type { FauxResponseStep } from '@earendil-works/pi-ai/providers/faux';
import {
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
} from '@earendil-works/pi-ai/providers/faux';
import { NodeExecutionEnv } from '@earendil-works/pi-durable/env/node';
import { registerTestCleanup, waitFor } from '@zgeoff/testing';
import { createTempDir } from '@zgeoff/testing/fs';
import { createFrameDecoder } from '../frames/create-frame-decoder';
import { encodeFrameParts } from '../frames/encode-frame-parts';
import { buildPiModels } from '../host/build-pi-models';
import { runPiTurn } from '../host/run-pi-turn';
import { PI_DURABLE_VERSION } from '../storage/pi-durable-version';
import { startStubStorageBridge } from '../test-utils/start-stub-storage-bridge';
import type { PiTurnLine } from '../types';
import { createPiSessionStore } from './create-pi-session-store';

async function setupTest() {
  const directory = createTempDir('atc-pi-store-');
  const bridgeSocket = join(directory.path, 'bridge.sock');
  const store = createPiSessionStore({ stateDir: directory.path, idleMs: 60_000 });
  const current = { turn: 1, token: 'token-1' };

  const bridge = await startStubStorageBridge(bridgeSocket, store, {
    isCurrent: (session, turn, token) =>
      session === toSessionID('s_pi') && turn === current.turn && token === current.token,
  });

  registerTestCleanup(async () => {
    await bridge.stop();
    await store.close();
  });

  return {
    directory: directory.path,
    store,
    endTurn: () => {
      current.turn += 1;
      current.token = `token-${current.turn}`;
    },
    dropConnections: bridge.dropConnections,

    // Runs one turn of the pi host against the store, with a scripted model that streams at the
    // given pace, and passes each line the host prints to onLine.
    runTurn: (
      turn: number,
      prompt: string,
      responses: FauxResponseStep[],
      options: {
        readonly tokensPerSecond?: number;
        readonly onLine?: (line: PiTurnLine) => void;
      } = {},
    ): Promise<void> => {
      current.turn = turn;
      current.token = `token-${turn}`;

      const faux = fauxProvider({
        provider: 'anthropic',
        models: [{ id: 'claude-test' }],
        tokenSize: { min: 4, max: 4 },
        ...(options.tokensPerSecond === undefined
          ? {}
          : { tokensPerSecond: options.tokensPerSecond }),
      });

      faux.setResponses(responses);

      return runPiTurn({
        input: {
          prompt,
          cwd: directory.path,
          model: 'anthropic/claude-test',
          thinking: null,
          tools: ['read', 'write', 'edit', 'bash'],
          skills: [],
          outputSchema: null,
          abortUnfinished: false,
        },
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
        writeLine: options.onLine ?? (() => {}),
      });
    },
    connect: async (hello: Readonly<Record<string, unknown>>) => {
      const decoder = createFrameDecoder();
      const lines: string[] = [];
      const values: unknown[] = [];

      const socket = await openBridgeLineSocket(bridgeSocket, (line) => {
        lines.push(line);

        const reading = decoder.readPart(line);

        if (reading.kind === 'frame') {
          values.push(reading.value);
        }
      });

      registerTestCleanup(() => {
        socket.end();
      });

      socket.writeLine(
        JSON.stringify({
          kind: 'pi-storage',
          session: 's_pi',
          turn: 1,
          token: 'token-1',
          piDurable: PI_DURABLE_VERSION,
          ...hello,
        }),
      );

      return {
        lines,
        values,
        closed: socket.closed,
        call: (id: number, method: string, args: readonly unknown[]) => {
          for (const part of encodeFrameParts(id, { id, method, args })) {
            socket.writeLine(part);
          }
        },
      };
    },
  };
}

test('it welcomes the host of the current turn and answers its calls', async () => {
  const ctx = await setupTest();
  const host = await ctx.connect({});

  host.call(1, 'conversation', ['missing-conversation']);

  await waitFor(() => {
    expect({ lines: host.lines.slice(0, 1), values: host.values }).toStrictEqual({
      lines: ['{"kind":"pi-storage-welcome"}'],
      values: [{ id: 1, ok: true, value: undefined }],
    });
  });
});

test('it answers a call of a method the store lacks with an error, and keeps serving', async () => {
  const ctx = await setupTest();
  const host = await ctx.connect({});

  host.call(1, 'dropTables', []);
  host.call(2, 'conversation', ['missing-conversation']);

  await waitFor(() => {
    expect(host.values).toStrictEqual([
      {
        id: 1,
        ok: false,
        name: 'StorageRequestError',
        message: "the store has no method 'dropTables'",
      },
      { id: 2, ok: true, value: undefined },
    ]);
  });
});

test('it refuses the hello of a turn that is not the current one', async () => {
  const ctx = await setupTest();
  const host = await ctx.connect({ turn: 1, token: 'token-from-an-old-turn' });

  await host.closed;

  expect(host.lines).toStrictEqual(['{"kind":"pi-storage-refused","reason":"stale_turn"}']);
});

test('it refuses the hello of a host on another pi-durable version', async () => {
  const ctx = await setupTest();
  const host = await ctx.connect({ piDurable: '0.0.1' });

  await host.closed;

  expect(host.lines).toStrictEqual(['{"kind":"pi-storage-refused","reason":"version"}']);
});

test('it closes the connection of a host whose turn ended, before it serves the call', async () => {
  const ctx = await setupTest();
  const host = await ctx.connect({});

  await waitFor(() => {
    expect(host.lines).toStrictEqual(['{"kind":"pi-storage-welcome"}']);
  });

  ctx.endTurn();
  host.call(1, 'mintId', []);

  await host.closed;

  expect(host.values).toStrictEqual([]);
});

test('it closes the first connection of a turn when a second one opens', async () => {
  const ctx = await setupTest();
  const first = await ctx.connect({});

  await ctx.connect({});

  expect(first.closed).resolves.toBeUndefined();
});

test("it deletes a session's store folder when it removes the store", async () => {
  const ctx = await setupTest();

  const folder = join(ctx.directory, 'pi', 's_pi');

  const host = await ctx.connect({});

  host.call(1, 'mintId', []);

  await waitFor(() => {
    expect(host.values).toHaveLength(1);
  });

  await ctx.store.removeStore(toSessionID('s_pi'));

  expect(existsSync(folder)).toBeFalse();
});

test('it ignores a first line that is no storage hello', async () => {
  const ctx = await setupTest();

  expect(
    ctx.store.openConnection(
      '{"kind":"hook","event":"Stop"}',
      {
        onLine: () => {},
        onClose: () => {},
        onEnd: () => {},
        writeLine: () => Promise.resolve(),
        close: () => {},
      },
      { isCurrent: () => true },
    ),
  ).toBeFalse();
});

test("it reads the root conversation's prompts, answers and tool results in order, and no other entry", async () => {
  const ctx = await setupTest();

  await ctx.runTurn(1, 'Write the notes.', [
    fauxAssistantMessage(fauxToolCall('bash', { command: 'echo written' }, { id: 'call-1' }), {
      stopReason: 'toolUse',
    }),
    fauxAssistantMessage('The notes are written.'),
  ]);

  const rows = await ctx.store.readTranscript(toSessionID('s_pi'));

  expect(rows).toStrictEqual([
    {
      thread: 'main',
      role: 'user',
      at: expect.any(Number),
      blocks: [{ type: 'text', text: 'Write the notes.' }],
      truncated: false,
    },
    {
      thread: 'main',
      role: 'assistant',
      at: expect.any(Number),
      blocks: [
        { type: 'tool_use', id: 'call-1', name: 'bash', input: '{"command":"echo written"}' },
      ],
      truncated: false,
    },
    {
      thread: 'main',
      role: 'user',
      at: expect.any(Number),
      blocks: [
        {
          type: 'tool_result',
          toolUseID: 'call-1',
          text: expect.stringContaining('written'),
          isError: false,
        },
      ],
      truncated: false,
    },
    {
      thread: 'main',
      role: 'assistant',
      at: expect.any(Number),
      blocks: [{ type: 'text', text: 'The notes are written.' }],
      truncated: false,
    },
  ]);
});

test('it reads an answer that a lost turn cut off as a truncated row, then the full answer the next turn sent again', async () => {
  const ctx = await setupTest();

  const answer = 'The notes hold one line. '.repeat(10).trim();

  // pi-durable stores a streamed partial answer within about a second, so the turn is lost once
  // the answer has streamed for longer than that.
  const streamed = { sinceMs: 0 };

  const cut = ctx.runTurn(1, 'Count the notes.', [fauxAssistantMessage(answer)], {
    tokensPerSecond: 20,
    onLine: (line) => {
      if (line.kind !== 'output') {
        return;
      }

      streamed.sinceMs ||= Date.now();

      if (Date.now() - streamed.sinceMs > 1200) {
        ctx.dropConnections();
      }
    },
  });

  await Promise.allSettled([cut]);

  await ctx.runTurn(2, 'Read the notes.', [
    fauxAssistantMessage(answer),
    fauxAssistantMessage('The notes say the build passed.'),
  ]);

  const rows = await ctx.store.readTranscript(toSessionID('s_pi'));

  expect(rows.map((row) => [row.role, row.blocks, row.truncated])).toStrictEqual([
    ['user', [{ type: 'text', text: 'Count the notes.' }], false],
    ['assistant', [{ type: 'text', text: expect.stringMatching(/^The notes/u) }], true],
    ['assistant', [{ type: 'text', text: answer }], false],
    ['user', [{ type: 'text', text: 'Read the notes.' }], false],
    ['assistant', [{ type: 'text', text: 'The notes say the build passed.' }], false],
  ]);
});

test('it reads no rows for a session with no store, and makes no store for it', async () => {
  const ctx = await setupTest();
  const rows = await ctx.store.readTranscript(toSessionID('s_new'));

  expect({ rows, made: existsSync(join(ctx.directory, 'pi', 's_new')) }).toStrictEqual({
    rows: [],
    made: false,
  });
});

test('it reads no rows for a session whose host opened the store and left before its first prompt', async () => {
  const ctx = await setupTest();
  const host = await ctx.connect({});

  await waitFor(() => {
    expect(host.lines).toStrictEqual(['{"kind":"pi-storage-welcome"}']);
  });

  const rows = await ctx.store.readTranscript(toSessionID('s_pi'));

  expect(rows).toStrictEqual([]);
});
