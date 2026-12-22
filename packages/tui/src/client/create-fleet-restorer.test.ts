import { expect, mock, test } from 'bun:test';
import type { SessionKey } from '../fleet/session-key';
import { createFleetRestorer } from './create-fleet-restorer';

function setupTest() {
  const deps = {
    mirror: { sessions: [] },
    readSize: () => ({ cols: 80, rows: 24 }),
    sendRequest: mock<() => Promise<unknown>>(),
    attach: mock<(key: SessionKey) => Promise<void>>(() => Promise.resolve()),
    showHomeNotice: mock<(text: string) => void>(),
  };

  return deps;
}

test('it shows why the local daemon refused a restore and attaches nothing', async () => {
  const ctx = setupTest();

  ctx.sendRequest.mockRejectedValue(new Error('database or disk is full'));

  const restoreFleet = createFleetRestorer({ ...ctx, primaryName: null });

  await restoreFleet();

  expect(ctx.showHomeNotice).toHaveBeenCalledExactlyOnceWith('database or disk is full');
  expect(ctx.attach).not.toHaveBeenCalled();
});

test('it names the daemon that refused a restore when the daemon has a name', async () => {
  const ctx = setupTest();

  ctx.sendRequest.mockRejectedValue(new Error('database or disk is full'));

  const restoreFleet = createFleetRestorer({ ...ctx, primaryName: 'box' });

  await restoreFleet();

  expect(ctx.showHomeNotice).toHaveBeenCalledExactlyOnceWith('box: database or disk is full');
});
