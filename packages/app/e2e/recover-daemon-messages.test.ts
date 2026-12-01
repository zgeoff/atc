import { expect, test } from 'bun:test';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { getRecord } from '@atc/core/test-utils/get-record';
import { getRecords } from '@atc/core/test-utils/get-records';
import { getString } from '@atc/core/test-utils/get-string';
import { resolveATCCommand } from '@atc/core/test-utils/resolve-atc-command';
import { createStubClaude } from '@atc/harness-claude/test-utils/create-stub-claude';
import { startDaemonProcess } from '@atc/lifecycle/test-utils/start-daemon-process';
import { waitForEvent } from '@atc/protocol/test-utils/wait-for-event';
import type { DaemonEvent } from '@atcx/contract';
import { waitFor } from '@zgeoff/testing';
import { createTempDir } from '@zgeoff/testing/fs';
import invariant from 'tiny-invariant';
import { createStubComposer } from '../src/test-utils/create-stub-composer';
import { runATC } from '../src/test-utils/run-atc';

function setupTest() {
  const temporaryDirectory = createTempDir('atc-e2e-messages-');
  const atc = resolveATCCommand();
  const configDir = join(temporaryDirectory.path, '.config', 'atc');

  mkdirSync(configDir, { recursive: true });

  return {
    home: temporaryDirectory.path,
    atc,
    configPath: join(configDir, 'config.json'),
    claude: createStubClaude(temporaryDirectory.path, {
      atc,
      composer: createStubComposer(temporaryDirectory.path),
    }),
  };
}

test('it delivers a message queued before a daemon crash to the restored session', async () => {
  const ctx = setupTest();

  writeFileSync(
    ctx.configPath,
    JSON.stringify({
      agents: { claude: { bin: ctx.claude } },

      restoreFleetOnRestart: false,
    }),
  );

  const daemon = startDaemonProcess({ command: ctx.atc, home: ctx.home });

  const client = await daemon.openClient();

  await client.sendHello('atc/test');

  writeFileSync(join(ctx.home, 'fake-claude-hold-start'), '');

  const spawned = await client.sendRequest('session.spawn', {
    cwd: ctx.home,
    resume: 'fake-1',
    cols: 80,
    rows: 24,
  });

  const originalID = getString(getRecord(spawned, 'session'), 'id');

  const sent = await client.sendRequest('session.message', {
    session: originalID,
    text: 'survive the crash',
  });

  const messageID = getString(sent, 'message');

  const before = await client.sendRequest('message.get', { message: messageID });

  await daemon.restart('SIGKILL');

  rmSync(join(ctx.home, 'fake-claude-hold-start'));
  writeFileSync(join(ctx.home, 'fake-claude-tap'), '');

  const revived = await daemon.openClient();

  const events: DaemonEvent[] = [];

  revived.onEvent = (event) => {
    events.push(event);
  };

  await revived.sendHello('atc/test');

  const restored = await revived.sendRequest('fleet.restore', { cols: 80, rows: 24 });

  const tapped = await waitFor(() => {
    const read = readFileSync(join(ctx.home, 'tap.jsonl'), 'utf8');

    expect(read).toInclude(messageID);

    return read;
  });

  const delivered = await waitForEvent(events, { ev: 'SessionMessage', status: 'delivered' });
  const listed = await revived.sendRequest('session.list');

  expect(before).toMatchObject({ status: 'queued' });
  expect(restored).toStrictEqual({ restored: 1 });
  expect(tapped).toInclude('survive the crash');
  expect(listed).toMatchObject({ sessions: [{ id: originalID }] });
  expect(delivered).toMatchObject({ sessionID: originalID, message: messageID });
});

test('it names a message event from before a daemon crash by the restored session', async () => {
  const ctx = setupTest();

  writeFileSync(
    ctx.configPath,
    JSON.stringify({
      agents: { claude: { bin: ctx.claude } },

      restoreFleetOnRestart: false,
    }),
  );

  const daemon = startDaemonProcess({ command: ctx.atc, home: ctx.home });

  const client = await daemon.openClient();

  await client.sendHello('atc/test');

  writeFileSync(join(ctx.home, 'fake-claude-hold-start'), '');

  const spawned = await client.sendRequest('session.spawn', {
    cwd: ctx.home,
    resume: 'fake-1',
    cols: 80,
    rows: 24,
  });

  const originalID = getString(getRecord(spawned, 'session'), 'id');

  const sent = await client.sendRequest('session.message', {
    session: originalID,
    text: 'survive the crash',
  });

  const messageID = getString(sent, 'message');

  const before = await client.sendRequest('message.get', { message: messageID });

  await daemon.restart('SIGKILL');

  rmSync(join(ctx.home, 'fake-claude-hold-start'));
  writeFileSync(join(ctx.home, 'fake-claude-tap'), '');

  const revived = await daemon.openClient();

  const events: DaemonEvent[] = [];

  revived.onEvent = (event) => {
    events.push(event);
  };

  await revived.sendHello('atc/test');
  await revived.sendRequest('fleet.restore', { cols: 80, rows: 24 });

  await waitForEvent(events, { ev: 'SessionMessage', status: 'delivered' });

  const read = await waitFor(async () => {
    const answer = await revived.sendRequest('events.read', {});

    const ours = getRecords(answer, 'events').filter((entry) => entry['message'] === messageID);

    expect(ours).toHaveLength(2);

    return ours;
  });

  expect(before).toMatchObject({ status: 'queued' });

  expect(read).toStrictEqual([
    {
      cursor: expect.toBeString(),
      at: expect.toBeNumber(),
      session: originalID,
      name: expect.toBeString(),
      kind: 'message-queued',
      detail: 'survive the crash',
      message: messageID,
    },
    {
      cursor: expect.toBeString(),
      at: expect.toBeNumber(),
      session: originalID,
      name: expect.toBeString(),
      kind: 'message-delivered',
      detail: 'survive the crash',
      message: messageID,
    },
  ]);
});

test('it names a message event sent before SessionStart by the restored session', async () => {
  const ctx = setupTest();

  writeFileSync(
    ctx.configPath,
    JSON.stringify({
      agents: { claude: { bin: ctx.claude } },

      restoreFleetOnRestart: false,
    }),
  );

  const daemon = startDaemonProcess({ command: ctx.atc, home: ctx.home });

  const client = await daemon.openClient();

  const events: DaemonEvent[] = [];

  client.onEvent = (event) => {
    events.push(event);
  };

  await client.sendHello('atc/test');

  writeFileSync(join(ctx.home, 'fake-claude-hold-start'), '');

  const spawned = await client.sendRequest('session.spawn', {
    cwd: ctx.home,
    cols: 80,
    rows: 24,
  });

  const originalID = getString(getRecord(spawned, 'session'), 'id');

  const sent = await client.sendRequest('session.message', {
    session: originalID,
    text: 'sent before start',
  });

  const messageID = getString(sent, 'message');

  await runATC({
    command: ctx.atc,
    args: ['hook-report', '--agent', 'claude'],
    home: ctx.home,
    env: { ATC_SOCKET: daemon.reporterSocketPath, ATC_SESSION_ID: originalID },
    stdin: JSON.stringify({ hook_event_name: 'SessionStart', session_id: 'fake-1' }),
  });

  await waitForEvent(events, { ev: 'SessionState', session: { agentSessionID: 'fake-1' } });

  await daemon.restart('SIGKILL');

  rmSync(join(ctx.home, 'fake-claude-hold-start'));

  const revived = await daemon.openClient();

  await revived.sendHello('atc/test');
  await revived.sendRequest('fleet.restore', { cols: 80, rows: 24 });

  const listed = await revived.sendRequest('session.list');

  const read = await waitFor(async () => {
    const answer = await revived.sendRequest('events.read', {});

    const ours = getRecords(answer, 'events').filter((entry) => entry['message'] === messageID);

    expect(ours).toHaveLength(1);

    return ours;
  });

  const [restored] = getRecords(listed, 'sessions');

  invariant(restored !== undefined, 'no session restored');

  expect(restored['id']).toBe(originalID);

  expect(read).toStrictEqual([
    {
      cursor: expect.toBeString(),
      at: expect.toBeNumber(),
      session: originalID,
      name: restored['name'],
      kind: 'message-queued',
      detail: 'sent before start',
      message: messageID,
    },
  ]);
});

test('it keeps a message answered through the answer command across a daemon restart that revives its session', async () => {
  const ctx = setupTest();

  writeFileSync(
    ctx.configPath,
    JSON.stringify({
      agents: { claude: { bin: ctx.claude } },
      restoreFleetOnRestart: true,
    }),
  );

  const daemon = startDaemonProcess({ command: ctx.atc, home: ctx.home });

  const client = await daemon.openClient();

  const events: DaemonEvent[] = [];

  client.onEvent = (event) => {
    events.push(event);
  };

  await client.sendHello('atc/test');

  writeFileSync(join(ctx.home, 'fake-claude-tap'), '');

  const spawned = await client.sendRequest('session.spawn', {
    cwd: ctx.home,
    cols: 80,
    rows: 24,
  });

  const id = getString(getRecord(spawned, 'session'), 'id');

  const sent = await client.sendRequest('session.message', {
    session: id,
    text: 'tidy the release notes',
  });

  const messageID = getString(sent, 'message');

  await waitForEvent(events, { ev: 'SessionMessage', status: 'delivered' });

  await runATC({
    command: ctx.atc,
    args: ['answer', '--message', messageID],
    home: ctx.home,
    env: { ATC_SOCKET: daemon.reporterSocketPath, ATC_SESSION_ID: id },
    stdin: 'the notes are tidy',
  });

  await waitForEvent(events, { ev: 'SessionMessage', status: 'answered' });

  await daemon.restart('SIGTERM');

  const revived = await daemon.openClient();

  await revived.sendHello('atc/test');

  // A loaded macOS runner can take longer than waitFor's default 5 s to restore the fleet, and the
  // e2e lane's 15 s limit still bounds the test.
  await waitFor(
    async () => {
      const listed = await revived.sendRequest('session.list');

      expect(listed).toMatchObject({ sessions: [{ id, alive: true }] });
    },
    { timeoutMs: 10_000 },
  );

  // The inbox drains in sent order, so a later message that reaches the
  // revived tap shows the tap was handed everything before it.
  const later = await revived.sendRequest('session.message', {
    session: id,
    text: 'list the open branches',
  });

  const laterID = getString(later, 'message');

  // The revived tap can take past waitFor's default to attach on a slow host. A message.get with
  // waitMs waits for a change from the first status it reads, so it would hold past a delivery
  // that came first; polling reads each status.
  const laterRead = await waitFor(
    async () => {
      const polled = await revived.sendRequest('message.get', { message: laterID });

      expect(polled['status']).not.toBe('queued');

      return polled;
    },
    { timeoutMs: 8000 },
  );

  const tapped = await waitFor(() => {
    const tapRead = readFileSync(join(ctx.home, 'tap.jsonl'), 'utf8');

    expect(tapRead).toInclude(laterID);

    return tapRead;
  });

  const read = await revived.sendRequest('message.get', { message: messageID });

  expect({
    message: laterRead['message'],
    status: laterRead['status'],
    text: laterRead['text'],
  }).toStrictEqual({
    message: laterID,
    status: 'delivered',
    text: 'list the open branches',
  });

  expect({
    message: read['message'],
    status: read['status'],
    text: read['text'],
    answer: read['answer'],
  }).toStrictEqual({
    message: messageID,
    status: 'answered',
    text: 'tidy the release notes',
    answer: 'the notes are tidy',
  });

  expect(tapped.split('\n').filter((line) => line.includes(messageID))).toHaveLength(1);
});
