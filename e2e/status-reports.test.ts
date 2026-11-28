import { expect, test } from 'bun:test';
import { startTestDaemon } from '@atc/app/test-utils/start-test-daemon';
import { isRecord } from '@atc/core';
import { getRecord } from '@atc/core/test-utils/get-record';
import { buildMockAgentAdapter } from '@atc/plugin-api/test-utils/build-mock-agent-adapter';
import type { DaemonEvent } from '@atcx/contract';
import { waitFor } from '@zgeoff/testing';

// The stand-in agent waits for a client to attach, then writes a status query and a
// device-attributes query in one chunk, and prints the first ten bytes it reads back.
test('it answers a status query before a client replies to the other query of the same chunk', async () => {
  const daemon = await startTestDaemon({
    prefix: 'atc-status-probe-',
    options: () => ({
      adapter: buildMockAgentAdapter({
        planSpawn: () => ({
          bin: 'bash',
          args: [
            '-c',
            String.raw`sleep 1; stty raw -echo; printf '\033]7501;?\033\\\033[c'; first=$(dd bs=1 count=10 2>/dev/null | od -An -c | tr -d ' \n'); printf 'FIRST:%s\n' "$first"; sleep 30`,
          ],
        }),
      }),
    }),
  });

  const spawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    cols: 60,
    rows: 12,
  });

  const id = getRecord(spawned, 'session')['id'];

  await daemon.client.sendRequest('session.attach', { session: id, cols: 60, rows: 12 });

  await waitFor(() => {
    expect(daemon.events).toSatisfyAny(
      (daemonEvent: DaemonEvent) =>
        daemonEvent.ev === 'SessionOutput' &&
        typeof daemonEvent.data === 'string' &&
        daemonEvent.data.includes('\u001B[c'),
    );
  });

  // the client's answer to the device-attributes query
  await daemon.client.sendRequest('session.input', { session: id, data: '\u001B[?62;c' });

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
    .map((daemonEvent) => String(daemonEvent.data))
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
