import { expect, test } from 'bun:test';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { getRecord } from '@atc/core/test-utils/get-record';
import { getString } from '@atc/core/test-utils/get-string';
import { resolveATCCommand } from '@atc/core/test-utils/resolve-atc-command';
import { createStubClaude } from '@atc/harness-claude/test-utils/create-stub-claude';
import { startDaemonProcess } from '@atc/lifecycle/test-utils/start-daemon-process';
import { waitForEvent } from '@atc/protocol/test-utils/wait-for-event';
import type { DaemonEvent } from '@atcx/contract';
import { waitFor } from '@zgeoff/testing';
import { createTempDir } from '@zgeoff/testing/fs';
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

test('it carries a message from queued through delivered to answered', async () => {
  const ctx = setupTest();

  writeFileSync(
    ctx.configPath,
    JSON.stringify({
      agents: { claude: { bin: ctx.claude } },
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

  // The session may have started without its tap connected yet, so the
  // message queues for the tap to drain.
  const sent = await client.sendRequest('session.message', {
    session: id,
    text: 'ping from test',
  });

  const messageID = getString(sent, 'message');

  const tapped = await waitFor(() => {
    const read = readFileSync(join(ctx.home, 'tap.jsonl'), 'utf8');

    expect(read).toInclude(messageID);

    return read;
  });

  const delivered = await waitForEvent(events, { ev: 'SessionMessage', status: 'delivered' });

  const reporter = await runATC({
    command: ctx.atc,
    args: ['answer', '--message', messageID],
    home: ctx.home,
    env: { ATC_SOCKET: daemon.reporterSocketPath, ATC_SESSION_ID: id },
    stdin: 'final text',
  });

  const answered = await waitForEvent(events, { ev: 'SessionMessage', status: 'answered' });
  const screen = await client.sendRequest('session.screen', { session: id });

  expect(tapped).toInclude('ping from test');

  expect(delivered).toMatchObject({
    sessionID: id,
    message: messageID,
    from: 'owner',
    sender: { kind: 'owner', name: 'owner' },
  });

  expect(reporter.exitCode).toBe(0);

  expect(answered).toMatchObject({
    sessionID: id,
    message: messageID,
    answerPreview: 'final text',
  });

  expect(getString(screen, 'text')).not.toInclude('ping from test');
});
