import { expect, onTestFinished, test } from 'bun:test';
import { appendFileSync, writeFileSync } from 'node:fs';
import { connect } from 'node:net';
import { join } from 'node:path';
import { buildStubClock } from '@atc/core/test-utils/build-stub-clock';
import { getRecord } from '@atc/core/test-utils/get-record';
import { getRecords } from '@atc/core/test-utils/get-records';
import { getString } from '@atc/core/test-utils/get-string';
import { openStreamRelay } from '@atc/plugin-api';
import type { HarnessRelay, RelayLink, RelayLinkConnection } from '@atc/plugin-api';
import { startRelayMux } from '@atc/reporters/relay-mux';
import { waitFor } from '@zgeoff/testing';
import { createTempDir } from '@zgeoff/testing/fs';
import { startStubAgentDaemon } from '../test-utils/start-stub-agent-daemon';

function setupTest() {
  return startStubAgentDaemon();
}

test('it reads hook events from the start through events.read', async () => {
  const ctx = await setupTest();

  const client = ctx.daemon.client;

  const ok = await client.sendRequest('session.spawn', {
    cwd: ctx.home,
    name: 'watched',
    cols: 80,
    rows: 24,
  });

  const id = getString(getRecord(ok, 'session'), 'id');

  const answer = await waitFor(async () => {
    const read = await client.sendRequest('events.read', {});

    expect(getRecords(read, 'events')).toHaveLength(2);

    return read;
  });

  expect(answer).toStrictEqual({
    events: [
      {
        cursor: expect.toBeString(),
        at: expect.toBeNumber(),
        session: id,
        name: 'watched',
        kind: 'started',
        detail: null,
      },
      {
        cursor: expect.toBeString(),
        at: expect.toBeNumber(),
        session: id,
        name: 'watched',
        kind: 'blocked',
        detail: 'needs permission',
      },
    ],
    cursor: expect.toBeString(),
    more: false,
  });
});

test('it reads nothing past the cursor of the last event through events.read', async () => {
  const ctx = await setupTest();

  const client = ctx.daemon.client;

  await client.sendRequest('session.spawn', { cwd: ctx.home, cols: 80, rows: 24 });

  const first = await waitFor(async () => {
    const read = await client.sendRequest('events.read', {});

    expect(getRecords(read, 'events')).toHaveLength(2);

    return read;
  });

  const cursor = getString(first, 'cursor');

  const next = await client.sendRequest('events.read', { cursor });

  expect(next).toStrictEqual({ events: [], cursor, more: false });
});

test('it reads the oldest retained event first through events.read from the start', async () => {
  const ctx = await setupTest();

  const client = ctx.daemon.client;

  const ok = await client.sendRequest('session.spawn', {
    cwd: ctx.home,
    name: 'oldest',
    cols: 80,
    rows: 24,
  });

  const id = getString(getRecord(ok, 'session'), 'id');

  await waitFor(async () => {
    const read = await client.sendRequest('events.read', {});

    expect(getRecords(read, 'events')).toHaveLength(2);
  });

  const first = await client.sendRequest('events.read', { from: 'start', limit: 1 });

  expect(first).toStrictEqual({
    events: [
      {
        cursor: expect.toBeString(),
        at: expect.toBeNumber(),
        session: id,
        name: 'oldest',
        kind: 'started',
        detail: null,
      },
    ],
    cursor: expect.toBeString(),
    more: true,
  });
});

test('it continues a read from the start from the cursor it returned', async () => {
  const ctx = await setupTest();

  const client = ctx.daemon.client;

  const ok = await client.sendRequest('session.spawn', {
    cwd: ctx.home,
    name: 'continued',
    cols: 80,
    rows: 24,
  });

  const id = getString(getRecord(ok, 'session'), 'id');

  await waitFor(async () => {
    const read = await client.sendRequest('events.read', {});

    expect(getRecords(read, 'events')).toHaveLength(2);
  });

  const first = await client.sendRequest('events.read', { from: 'start', limit: 1 });
  const next = await client.sendRequest('events.read', { cursor: first['cursor'], limit: 1 });

  expect(next).toStrictEqual({
    events: [
      {
        cursor: expect.toBeString(),
        at: expect.toBeNumber(),
        session: id,
        name: 'continued',
        kind: 'blocked',
        detail: 'needs permission',
      },
    ],
    cursor: expect.toBeString(),
    more: false,
  });
});

test('it holds events.read open until the next event arrives', async () => {
  const ctx = await setupTest();

  const client = ctx.daemon.client;

  const first = await client.sendRequest('events.read', {});

  // The longest hold the daemon allows outlasts the test's own deadline, so
  // only an answer the next event releases lets the test finish.
  const pending = client.sendRequest('events.read', {
    cursor: first['cursor'],
    waitMs: 30_000,
  });

  const ok = await client.sendRequest('session.spawn', {
    cwd: ctx.home,
    name: 'late',
    cols: 80,
    rows: 24,
  });

  const answered = await pending;

  expect(answered).toMatchObject({
    events: [{ kind: 'started', session: getRecord(ok, 'session')['id'] }],
  });
});

test("it reads the first page of a claude session's transcript through session.read", async () => {
  const ctx = await setupTest();

  const client = ctx.daemon.client;

  writeFileSync(
    join(ctx.home, 'fake-transcript.jsonl'),
    [
      {
        type: 'user',
        message: { role: 'user', content: 'fix the auth bug' },
        timestamp: '2026-10-01T10:00:00.000Z',
      },
      {
        type: 'assistant',
        message: {
          role: 'assistant',
          content: [
            { type: 'text', text: 'Running the tests.' },
            { type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'bun test' } },
          ],
        },
        timestamp: '2026-10-01T10:00:05.000Z',
      },
      {
        type: 'user',
        message: {
          role: 'user',
          content: [{ type: 'tool_result', tool_use_id: 't1', content: 'ok' }],
        },
        timestamp: '2026-10-01T10:00:06.000Z',
      },
      {
        type: 'assistant',
        message: { role: 'assistant', content: [{ type: 'text', text: 'All green.' }] },
        timestamp: '2026-10-01T10:00:09.000Z',
      },
    ]
      .map((line) => `${JSON.stringify(line)}\n`)
      .join(''),
  );

  const ok = await client.sendRequest('session.spawn', { cwd: ctx.home, cols: 80, rows: 24 });

  const id = getString(getRecord(ok, 'session'), 'id');

  // The transcript reads once the session's start has bound its path.
  const page = await waitFor(async () => {
    const read = await client.sendRequest('session.read', { session: id, limit: 2 });

    expect(getRecords(read, 'rows')).toHaveLength(2);

    return read;
  });

  expect(page).toStrictEqual({
    rows: [
      {
        role: 'user',
        text: 'fix the auth bug',
        tools: [],
        at: Date.parse('2026-10-01T10:00:00.000Z'),
      },
      {
        role: 'assistant',
        text: 'Running the tests.',
        tools: [{ name: 'Bash', input: 'bun test' }],
        at: Date.parse('2026-10-01T10:00:05.000Z'),
      },
    ],
    cursor: expect.toBeString(),
    more: true,
  });
});

test("it reads the rest of a claude session's transcript from a page cursor", async () => {
  const ctx = await setupTest();

  const client = ctx.daemon.client;

  writeFileSync(
    join(ctx.home, 'fake-transcript.jsonl'),
    [
      {
        type: 'user',
        message: { role: 'user', content: 'fix the auth bug' },
        timestamp: '2026-10-01T10:00:00.000Z',
      },
      {
        type: 'assistant',
        message: { role: 'assistant', content: [{ type: 'text', text: 'Running the tests.' }] },
        timestamp: '2026-10-01T10:00:05.000Z',
      },
      {
        type: 'user',
        message: {
          role: 'user',
          content: [{ type: 'tool_result', tool_use_id: 't1', content: 'ok' }],
        },
        timestamp: '2026-10-01T10:00:06.000Z',
      },
      {
        type: 'assistant',
        message: { role: 'assistant', content: [{ type: 'text', text: 'All green.' }] },
        timestamp: '2026-10-01T10:00:09.000Z',
      },
    ]
      .map((line) => `${JSON.stringify(line)}\n`)
      .join(''),
  );

  const ok = await client.sendRequest('session.spawn', { cwd: ctx.home, cols: 80, rows: 24 });

  const id = getString(getRecord(ok, 'session'), 'id');

  const first = await waitFor(async () => {
    const read = await client.sendRequest('session.read', { session: id, limit: 2 });

    expect(getRecords(read, 'rows')).toHaveLength(2);

    return read;
  });

  const second = await client.sendRequest('session.read', {
    session: id,
    cursor: first['cursor'],
    limit: 2,
  });

  expect(second).toStrictEqual({
    rows: [
      {
        role: 'assistant',
        text: 'All green.',
        tools: [],
        at: Date.parse('2026-10-01T10:00:09.000Z'),
      },
    ],
    cursor: expect.toBeString(),
    more: false,
  });
});

test("it reads a line appended to a claude session's transcript from the last cursor", async () => {
  const ctx = await setupTest();

  const client = ctx.daemon.client;

  writeFileSync(
    join(ctx.home, 'fake-transcript.jsonl'),
    `${JSON.stringify({
      type: 'user',
      message: { role: 'user', content: 'fix the auth bug' },
      timestamp: '2026-10-01T10:00:00.000Z',
    })}\n`,
  );

  const ok = await client.sendRequest('session.spawn', { cwd: ctx.home, cols: 80, rows: 24 });

  const id = getString(getRecord(ok, 'session'), 'id');

  const first = await waitFor(async () => {
    const read = await client.sendRequest('session.read', { session: id, limit: 2 });

    expect(getRecords(read, 'rows')).toHaveLength(1);

    return read;
  });

  appendFileSync(
    join(ctx.home, 'fake-transcript.jsonl'),
    `${JSON.stringify({
      type: 'user',
      message: { role: 'user', content: 'thanks' },
      timestamp: '2026-10-01T10:01:00.000Z',
    })}\n`,
  );

  const next = await client.sendRequest('session.read', {
    session: id,
    cursor: first['cursor'],
    limit: 2,
  });

  expect(next).toStrictEqual({
    rows: [{ role: 'user', text: 'thanks', tools: [], at: Date.parse('2026-10-01T10:01:00.000Z') }],
    cursor: expect.toBeString(),
    more: false,
  });
});

test('it carries each line both ways once and in order across a dropped connection', async () => {
  const directory = createTempDir('atc-stream-relay-');
  const socketPath = join(directory.path, 'bridge.sock');
  const clock = buildStubClock(0);

  const encoder = new TextEncoder();

  const stdout: Uint8Array[] = [];

  const listeners = new Set<(data: Uint8Array) => void>();

  const mux = await startRelayMux({
    socketPath,
    writeStdout: (text) => {
      const bytes = encoder.encode(text);

      stdout.push(bytes);

      for (const listener of listeners) {
        listener(bytes);
      }
    },
  });

  onTestFinished(async () => {
    await mux.stop();
  });

  const ends: ((end: 'dropped' | 'lost') => void)[] = [];

  const forwards = new Set<(bytes: Uint8Array) => void>();

  const link: RelayLink = {
    open: () => {
      const data: ((bytes: Uint8Array) => void)[] = [];

      const forward = (bytes: Uint8Array) => {
        for (const listener of data) {
          listener(bytes);
        }
      };

      listeners.add(forward);
      forwards.add(forward);

      const connection: RelayLinkConnection = {
        onData: (listener) => {
          data.push(listener);

          for (const chunk of stdout) {
            listener(chunk);
          }
        },
        onEnd: (listener) => {
          ends.push(listener);
        },
        write: (bytes) => {
          mux.feed(bytes);

          return Promise.resolve();
        },
        detach: () => {
          listeners.delete(forward);
        },
      };

      return Promise.resolve(connection);
    },
  };

  const relays: HarnessRelay[] = [];
  const lines: string[] = [];

  const opened = openStreamRelay(
    link,
    (relay) => {
      relays.push(relay);

      relay.onLine((line) => {
        lines.push(line);
      });
    },
    { reconnectDelaysMs: [100], clock },
  );

  onTestFinished(() => {
    opened.stop();
  });

  await opened.listening;

  const ctx = await {
    clock,
    relays,
    lines,
    drop: () => {
      for (const forward of forwards) {
        listeners.delete(forward);
      }

      forwards.clear();

      for (const listener of ends) {
        listener('dropped');
      }

      ends.length = 0;
    },
    connectReporter: async () => {
      const socket = connect(socketPath);
      const received: string[] = [];

      socket.on('error', () => {});
      socket.setEncoding('utf8');

      socket.on('data', (text: string) => {
        received.push(text);
      });

      onTestFinished(() => {
        socket.destroy();
      });

      await new Promise<void>((resolve) => {
        socket.once('connect', resolve);
      });

      return { socket, received };
    },
  };

  const reporter = await ctx.connectReporter();

  reporter.socket.write('up 1\n');

  await waitFor(() => {
    expect(ctx.lines).toStrictEqual(['up 1']);
  });

  ctx.drop();
  reporter.socket.write('up 2\nup 3\n');

  await ctx.relays[0]?.writeLine('down 1');

  ctx.clock.advance(100);

  await waitFor(() => {
    expect(ctx.lines).toStrictEqual(['up 1', 'up 2', 'up 3']);
  });

  await ctx.relays[0]?.writeLine('down 2');

  await waitFor(() => {
    expect(reporter.received.join('')).toBe('down 1\ndown 2\n');
  });
});

test('it closes the reporter when the daemon closes its side of the bridge connection', async () => {
  const directory = createTempDir('atc-stream-relay-');
  const socketPath = join(directory.path, 'bridge.sock');
  const clock = buildStubClock(0);

  const encoder = new TextEncoder();

  const stdout: Uint8Array[] = [];

  const listeners = new Set<(data: Uint8Array) => void>();

  const mux = await startRelayMux({
    socketPath,
    writeStdout: (text) => {
      const bytes = encoder.encode(text);

      stdout.push(bytes);

      for (const listener of listeners) {
        listener(bytes);
      }
    },
  });

  onTestFinished(async () => {
    await mux.stop();
  });

  const ends: ((end: 'dropped' | 'lost') => void)[] = [];

  const forwards = new Set<(bytes: Uint8Array) => void>();

  const link: RelayLink = {
    open: () => {
      const data: ((bytes: Uint8Array) => void)[] = [];

      const forward = (bytes: Uint8Array) => {
        for (const listener of data) {
          listener(bytes);
        }
      };

      listeners.add(forward);
      forwards.add(forward);

      const connection: RelayLinkConnection = {
        onData: (listener) => {
          data.push(listener);

          for (const chunk of stdout) {
            listener(chunk);
          }
        },
        onEnd: (listener) => {
          ends.push(listener);
        },
        write: (bytes) => {
          mux.feed(bytes);

          return Promise.resolve();
        },
        detach: () => {
          listeners.delete(forward);
        },
      };

      return Promise.resolve(connection);
    },
  };

  const relays: HarnessRelay[] = [];
  const lines: string[] = [];

  const opened = openStreamRelay(
    link,
    (relay) => {
      relays.push(relay);

      relay.onLine((line) => {
        lines.push(line);
      });
    },
    { reconnectDelaysMs: [100], clock },
  );

  onTestFinished(() => {
    opened.stop();
  });

  await opened.listening;

  const ctx = await {
    clock,
    relays,
    lines,
    drop: () => {
      for (const forward of forwards) {
        listeners.delete(forward);
      }

      forwards.clear();

      for (const listener of ends) {
        listener('dropped');
      }

      ends.length = 0;
    },
    connectReporter: async () => {
      const socket = connect(socketPath);
      const received: string[] = [];

      socket.on('error', () => {});
      socket.setEncoding('utf8');

      socket.on('data', (text: string) => {
        received.push(text);
      });

      onTestFinished(() => {
        socket.destroy();
      });

      await new Promise<void>((resolve) => {
        socket.once('connect', resolve);
      });

      return { socket, received };
    },
  };

  const reporter = await ctx.connectReporter();

  await waitFor(() => {
    expect(ctx.relays).toHaveLength(1);
  });

  const closed = new Promise<void>((resolve) => {
    reporter.socket.once('close', () => {
      resolve();
    });
  });

  ctx.relays[0]?.close();

  await closed;
});
