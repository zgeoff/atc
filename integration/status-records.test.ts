import { expect, test } from 'bun:test';
import { startTestDaemon } from '@atc/app/test-utils/start-test-daemon';
import { getRecord } from '@atc/core/test-utils/get-record';
import { buildMockAgentAdapter } from '@atc/plugin-api/test-utils/build-mock-agent-adapter';
import { waitFor } from '@zgeoff/testing';

test('it leaves only the finished child record in the descriptor once the agent exits', async () => {
  const daemon = await startTestDaemon({
    prefix: 'atc-status-records-',
    options: () => ({
      adapter: buildMockAgentAdapter({
        planSpawn: () => ({
          bin: 'bash',
          args: [
            '-c',
            String.raw`sleep 1; printf '\033]7501;state=working\033\\'; printf '\033]7501;state=done:id=build:title=QnVpbGQ=\033\\'; printf '\033]7501;state=blocked:kind=question:id=deploy\033\\'; sleep 1`,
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

  const sessionID = getRecord(spawned, 'session')['id'];

  await waitFor(async () => {
    const list = await daemon.client.sendRequest('session.list');

    expect(list['sessions']).toStrictEqual([
      expect.objectContaining({
        id: sessionID,
        state: 'exited',
        statusRecords: [{ id: 'build', state: 'done', title: 'Build' }],
      }),
    ]);
  });
});

test('it lists the child records of a running agent, so a client reads them while they hold', async () => {
  const daemon = await startTestDaemon({
    prefix: 'atc-status-records-',
    options: () => ({
      adapter: buildMockAgentAdapter({
        planSpawn: () => ({
          bin: 'bash',
          args: [
            '-c',
            String.raw`sleep 1; printf '\033]7501;state=working\033\\'; printf '\033]7501;state=blocked:kind=question:id=deploy\033\\'; sleep 30`,
          ],
        }),
      }),
    }),
  });

  await daemon.client.sendRequest('session.spawn', { cwd: daemon.directory, cols: 60, rows: 12 });

  await waitFor(async () => {
    const list = await daemon.client.sendRequest('session.list');

    expect(list['sessions']).toStrictEqual([
      expect.objectContaining({
        statusRecords: [{ id: 'deploy', state: 'blocked', kind: 'question' }],
      }),
    ]);
  });
});
