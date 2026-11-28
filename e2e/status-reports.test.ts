import { expect, onTestFinished, test } from 'bun:test';
import { startTestDaemon } from '@atc/app/test-utils/start-test-daemon';
import { isRecord } from '@atc/core';
import { getRecord } from '@atc/core/test-utils/get-record';
import { buildMockAgentAdapter } from '@atc/plugin-api/test-utils/build-mock-agent-adapter';
import { createSessionEmulator } from '@atc/tui';
import type { DaemonEvent } from '@atcx/contract';
import { waitFor } from '@zgeoff/testing';

// The stand-in agent writes a status query and a device-attributes query in one chunk once a
// client has attached and resized it, then prints the first ten bytes it reads back. The client
// is the TUI's own emulator, which answers the device-attributes query as soon as it parses it.
test('it answers a status query before a client replies to the other query of the same chunk', async () => {
  const daemon = await startTestDaemon({
    prefix: 'atc-status-probe-',
    options: () => ({
      adapter: buildMockAgentAdapter({
        planSpawn: () => ({
          bin: 'bash',
          args: [
            '-c',
            String.raw`stty raw -echo; trap 'if [ -z "$asked" ]; then asked=1; printf "\033]7501;?\033\134\033[c"; first=$(dd bs=1 count=10 2>/dev/null | od -An -c | tr -d " \n"); printf "FIRST:%s\n" "$first"; fi' WINCH; printf READY; while :; do sleep 30 & wait $!; done`,
          ],
        }),
      }),
    }),
  });

  const emulator = createSessionEmulator({
    cols: 70,
    rows: 14,
    readFacts: () => ({
      depth: 'truecolor',
      background: { red: 0, green: 0, blue: 0 },
      foreground: { red: 255, green: 255, blue: 255 },
      kittyKeyboard: false,
    }),
  });

  onTestFinished(() => {
    emulator.dispose();
  });

  const spawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    cols: 60,
    rows: 12,
  });

  const id = getRecord(spawned, 'session')['id'];
  const recordEvent = daemon.client.onEvent;

  daemon.client.onEvent = (daemonEvent) => {
    recordEvent?.(daemonEvent);

    if (daemonEvent.ev === 'SessionOutput' && typeof daemonEvent.data === 'string') {
      void emulator.write(daemonEvent.data);
    }
  };

  emulator.onReply((bytes) => {
    void daemon.client.sendRequest('session.input', { session: id, data: bytes });
  });

  // A resize that arrives before the trap is set is lost.
  await waitFor(async () => {
    const screen = await daemon.client.sendRequest('session.screen', { session: id });

    expect(screen['text']).toInclude('READY');
  });

  await daemon.client.sendRequest('session.attach', { session: id, cols: 70, rows: 14 });

  await waitFor(() => {
    expect(daemon.events).toSatisfyAny(
      (daemonEvent: DaemonEvent) =>
        daemonEvent.ev === 'SessionOutput' &&
        typeof daemonEvent.data === 'string' &&
        daemonEvent.data.includes('FIRST:'),
    );
  });

  const printed = daemon.events
    .filter((daemonEvent) => daemonEvent.ev === 'SessionOutput')
    .map((daemonEvent) => daemonEvent.data)
    .join('');

  expect(printed).toInclude('FIRST:033]7501;?033\\');
});

test('it takes the state of a session from the status reports its agent writes', async () => {
  const daemon = await startTestDaemon({
    prefix: 'atc-status-report-',
    options: () => ({
      adapter: buildMockAgentAdapter({
        planSpawn: () => ({
          bin: 'bash',
          args: [
            '-c',
            String.raw`sleep 1; stty raw -echo; printf '\033]7501;state=working:msg=VGhpbmtpbmc=\033\\'; sleep 0.3; printf '\033]7501;state=blocked:kind=permission:msg=YXBwcm92ZSBCYXNo\033\\'; sleep 30`,
          ],
        }),
      }),
    }),
  });

  await daemon.client.sendRequest('session.spawn', { cwd: daemon.directory, cols: 60, rows: 12 });

  await waitFor(() => {
    expect(
      daemon.events.find(
        (daemonEvent) =>
          daemonEvent.ev === 'SessionState' &&
          isRecord(daemonEvent.session) &&
          daemonEvent.session.state === 'blocked',
      ),
    ).toMatchObject({ session: { kind: 'permission', lastMsg: 'approve Bash' } });
  });
});
