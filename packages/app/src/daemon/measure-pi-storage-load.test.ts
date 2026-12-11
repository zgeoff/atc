import { expect, test } from 'bun:test';
import { buildMockAgentEntry } from '@atc/config/test-utils/build-mock-agent-entry';
import { getRecord } from '@atc/core/test-utils/get-record';
import { getString } from '@atc/core/test-utils/get-string';
import { createPiAdapter } from '@atc/harness-pi';
import { createPiSessionStore } from '@atc/harness-pi/store';
import { createStubPiHost } from '@atc/harness-pi/test-utils/create-stub-pi-host';
import type { SessionStore } from '@atc/plugin-api';
import { createFrameDecoder } from '../../../harnesses/pi/src/frames/create-frame-decoder';
import { isRecord } from '@zgeoff/std';
import { waitFor } from '@zgeoff/testing';
import { createTempDir } from '@zgeoff/testing/fs';
import { startTestDaemon } from '../test-utils/start-test-daemon';

// A measured run, not a test to keep: 10 pi turns at once against one daemon's storage server.
const TURNS = Number(process.env['PI_LOAD_TURNS'] ?? '10');

test(`it measures the storage latency of ${TURNS} pi turns at once`, async () => {
  const stateDir = createTempDir('atc-pi-load-').path;
  const steps = [
    { tool: 'bash', args: { command: 'echo one >> notes.txt' } },
    { tool: 'bash', args: { command: 'echo two >> notes.txt' } },
    { tool: 'bash', args: { command: 'echo three >> notes.txt' } },
    { text: 'The notes hold three lines. '.repeat(40) },
  ];
  const host = createStubPiHost(stateDir, { 1: steps });
  const store = createPiSessionStore({ stateDir, idleMs: 60_000 });
  const storageMs: number[] = [];

  const timedStore: SessionStore = {
    ...store,
    openConnection: (firstLine, relay, turns) => {
      const requests = createFrameDecoder();
      const answers = createFrameDecoder();
      const started = new Map<number, number>();

      return store.openConnection(
        firstLine,
        {
          ...relay,
          onLine: (listener) => {
            relay.onLine((line) => {
              const reading = requests.readPart(line);

              if (reading.kind === 'frame') {
                started.set(Number(isRecord(reading.value) ? reading.value['id'] : Number.NaN), performance.now());
              }

              listener(line);
            });
          },
          writeLine: (line) => {
            const reading = answers.readPart(line);

            if (reading.kind === 'frame') {
              const id = Number(isRecord(reading.value) ? reading.value['id'] : Number.NaN);
              const start = started.get(id);

              if (start !== undefined) {
                storageMs.push(performance.now() - start);
                started.delete(id);
              }
            }

            return relay.writeLine(line);
          },
        },
        turns,
      );
    },
  };

  const daemon = await startTestDaemon({
    prefix: 'atc-pi-load-',
    options: () => ({
      adapter: createPiAdapter(
        buildMockAgentEntry({
          id: 'pi',
          kind: 'pi',
          args: [...host.args],
          model: 'anthropic/claude-test',
          apiKeyHelper: "printf 'sk-ant-api03-%s' helper-key",
        }),
        host.atcArgv,
        new Map(),
        store.readTranscript,
      ),
      sessionStores: [timedStore],
    }),
  });

  // The daemon's own request latency while the turns run, from a session.list every 10 ms.
  const listMs: number[] = [];
  let running = true;

  const sampling = (async () => {
    while (running) {
      const start = performance.now();

      await daemon.client.sendRequest('session.list', {});
      listMs.push(performance.now() - start);
      await Bun.sleep(10);
    }
  })();

  const startedAt = performance.now();

  const sessions = await Promise.all(
    Array.from({ length: TURNS }, async (_, index) => {
      const spawned = await daemon.client.sendRequest('session.spawn', {
        cwd: createTempDir(`atc-pi-load-${index}-`).path,
        agent: 'pi',
        mode: 'headless',
        prompt: `Write the notes, ${index}.`,
      });

      return getString(getRecord(spawned, 'session'), 'id');
    }),
  );

  const ends = await Promise.all(
    sessions.map((session) =>
      waitFor(
        async () => {
          const answer = await daemon.client.sendRequest('session.get', { session, turn: 1 });

          expect(getRecord(answer, 'turn')['state']).toBe('ended');

          return { end: getRecord(answer, 'turn')['end'], at: performance.now() - startedAt };
        },
        { timeoutMs: 120_000, intervalMs: 20 },
      ),
    ),
  );

  running = false;
  await sampling;

  const pick = (values: number[], quantile: number) => {
    const sorted = values.toSorted((a, b) => a - b);

    return sorted[Math.min(sorted.length - 1, Math.floor(quantile * sorted.length))]?.toFixed(1);
  };

  const summary = (values: number[]) => ({
    count: values.length,
    p50: pick(values, 0.5),
    p95: pick(values, 0.95),
    p99: pick(values, 0.99),
    max: pick(values, 1),
  });

  console.log(
    'PI_LOAD',
    JSON.stringify({
      turns: TURNS,
      kinds: ends.map((end) => (isRecord(end.end) ? end.end['kind'] : null)),
      wallMs: summary(ends.map((end) => end.at)),
      storageMs: summary(storageMs),
      sessionListMs: summary(listMs),
    }),
  );
}, 180_000);
