import { expect, mock, test } from 'bun:test';
import type { DaemonName, SessionKey } from '../fleet/session-key';
import { createFleetRestorer } from './create-fleet-restorer';

test('it reports a restore the daemon refuses and attaches nothing', async () => {
  const failure = new Error('database or disk is full');

  const attach = mock<(key: SessionKey) => Promise<void>>(() => Promise.resolve());
  const reportFailure = mock<(daemon: DaemonName, error: unknown) => void>();

  const restoreFleet = createFleetRestorer({
    primaryName: null,
    mirror: { sessions: [] },
    readSize: () => ({ cols: 80, rows: 24 }),
    sendRequest: () => Promise.reject(failure),
    attach,
    reportFailure,
  });

  await restoreFleet();

  expect(reportFailure).toHaveBeenCalledExactlyOnceWith(null, failure);
  expect(attach).not.toHaveBeenCalled();
});
