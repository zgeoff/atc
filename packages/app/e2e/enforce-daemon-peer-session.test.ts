import { expect, test } from 'bun:test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { getRecord } from '@atc/core/test-utils/get-record';
import { getString } from '@atc/core/test-utils/get-string';
import { resolveATCCommand } from '@atc/core/test-utils/resolve-atc-command';
import { startDaemonProcess } from '@atc/lifecycle/test-utils/start-daemon-process';
import { createStubBin } from '@zgeoff/testing/bin';
import { createTempDir } from '@zgeoff/testing/fs';

function setupTest() {
  const temporaryDirectory = createTempDir('atc-e2e-peer-');
  const configDir = join(temporaryDirectory.path, '.config', 'atc');

  mkdirSync(configDir, { recursive: true });

  return {
    home: temporaryDirectory.path,
    atc: resolveATCCommand(),
    configPath: join(configDir, 'config.json'),
  };
}

test("it answers the handshake of a client outside every session that gives a session's id with no peer session", async () => {
  const ctx = setupTest();

  writeFileSync(
    ctx.configPath,
    JSON.stringify({ agents: { claude: { bin: join(ctx.home, 'idle-agent') } } }),
  );

  createStubBin(ctx.home, 'idle-agent', { script: '#!/usr/bin/env bash\nexec cat\n' });

  const daemon = startDaemonProcess({ command: ctx.atc, home: ctx.home });

  const owner = await daemon.openClient();

  await owner.sendHello('atc/test');

  const spawned = await owner.sendRequest('session.spawn', { cwd: ctx.home, cols: 80, rows: 24 });

  const id = getString(getRecord(spawned, 'session'), 'id');

  const claimant = await daemon.openClient();
  const hello = await claimant.sendHello('atc/test', { session: id });

  expect(hello['peerSession']).toBeNull();
});

test("it lets the owner's client outside every session add to a session's scope", async () => {
  const ctx = setupTest();

  writeFileSync(
    ctx.configPath,
    JSON.stringify({ agents: { claude: { bin: join(ctx.home, 'idle-agent') } } }),
  );

  createStubBin(ctx.home, 'idle-agent', { script: '#!/usr/bin/env bash\nexec cat\n' });

  const daemon = startDaemonProcess({ command: ctx.atc, home: ctx.home });

  const client = await daemon.openClient();

  await client.sendHello('atc/test');

  const spawned = await client.sendRequest('session.spawn', { cwd: ctx.home, cols: 80, rows: 24 });

  const id = getString(getRecord(spawned, 'session'), 'id');

  const added = await client.sendRequest('session.scope.add', { session: id, scope: {} });

  expect(getRecord(added, 'record')['session']).toBe(id);
});

test("it labels a message from the owner's client as the owner, whatever from it gives", async () => {
  const ctx = setupTest();

  writeFileSync(
    ctx.configPath,
    JSON.stringify({ agents: { claude: { bin: join(ctx.home, 'idle-agent') } } }),
  );

  createStubBin(ctx.home, 'idle-agent', { script: '#!/usr/bin/env bash\nexec cat\n' });

  const daemon = startDaemonProcess({ command: ctx.atc, home: ctx.home });

  const client = await daemon.openClient();

  await client.sendHello('atc/test');

  const spawned = await client.sendRequest('session.spawn', { cwd: ctx.home, cols: 80, rows: 24 });

  const id = getString(getRecord(spawned, 'session'), 'id');

  const sent = await client.sendRequest('session.message', {
    session: id,
    text: 'is the build green?',
    from: 'release-bot',
  });

  const read = await client.sendRequest('message.get', { message: sent['message'] });

  expect([read['from'], read['sender']]).toStrictEqual(['owner', { kind: 'owner', name: 'owner' }]);
});

test('it labels a message from a program outside every session as local, with the from it gives', async () => {
  const ctx = setupTest();

  writeFileSync(
    ctx.configPath,
    JSON.stringify({ agents: { claude: { bin: join(ctx.home, 'idle-agent') } } }),
  );

  createStubBin(ctx.home, 'idle-agent', { script: '#!/usr/bin/env bash\nexec cat\n' });

  const daemon = startDaemonProcess({ command: ctx.atc, home: ctx.home });

  const owner = await daemon.openClient();

  await owner.sendHello('atc/test');

  const spawned = await owner.sendRequest('session.spawn', { cwd: ctx.home, cols: 80, rows: 24 });

  const id = getString(getRecord(spawned, 'session'), 'id');

  const program = await daemon.openClient();

  await program.sendHello('tide-sweeper');

  const named = await program.sendRequest('session.message', {
    session: id,
    text: 'two branches went stale overnight',
    from: 'lane-watch',
  });

  const unnamed = await program.sendRequest('session.message', {
    session: id,
    text: 'the sweep finished',
  });

  const readNamed = await owner.sendRequest('message.get', { message: named['message'] });
  const readUnnamed = await owner.sendRequest('message.get', { message: unnamed['message'] });

  expect([readNamed['from'], readNamed['sender']]).toStrictEqual([
    'lane-watch',
    { kind: 'local', name: 'lane-watch' },
  ]);

  expect([readUnnamed['from'], readUnnamed['sender']]).toStrictEqual([
    'tide-sweeper',
    { kind: 'local', name: 'tide-sweeper' },
  ]);
});
