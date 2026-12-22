import { expect, mock, test } from 'bun:test';
import type { SessionKey } from '../fleet/session-key';
import { createFleetRestorer } from './create-fleet-restorer';

test('it shows why the local daemon refused a restore and attaches nothing', async () => {
  const attach = mock<(key: SessionKey) => Promise<void>>(() => Promise.resolve());
  const showHomeNotice = mock<(text: string) => void>();

  const restoreFleet = createFleetRestorer({
    primaryName: null,
    mirror: { sessions: [] },
    readSize: () => ({ cols: 80, rows: 24 }),
    sendRequest: () => Promise.reject(new Error('database or disk is full')),
    attach,
    showHomeNotice,
  });

  await restoreFleet();

  expect(showHomeNotice).toHaveBeenCalledExactlyOnceWith('database or disk is full');
  expect(attach).not.toHaveBeenCalled();
});

test('it names the daemon that refused a restore when the daemon has a name', async () => {
  const showHomeNotice = mock<(text: string) => void>();

  const restoreFleet = createFleetRestorer({
    primaryName: 'box',
    mirror: { sessions: [] },
    readSize: () => ({ cols: 80, rows: 24 }),
    sendRequest: () => Promise.reject(new Error('database or disk is full')),
    attach: () => Promise.resolve(),
    showHomeNotice,
  });

  await restoreFleet();

  expect(showHomeNotice).toHaveBeenCalledExactlyOnceWith('box: database or disk is full');
});
