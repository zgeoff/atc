import type { RemoteDaemon } from '@atc/config';
import type { LifecycleHost } from '@atc/lifecycle';
import { logClientEvent } from '@atc/lifecycle';
import type { TUIHost } from '@atc/tui';
import { loadShippedConfig } from '../plugins/load-shipped-config';
import { createRemoteDaemonEntry } from '../remote-daemon/create-remote-daemon-entry';

export function createRemoteTUIHost(host: LifecycleHost, daemon: RemoteDaemon): TUIHost {
  return {
    logEvent: logClientEvent,
    readConfig: () => loadShippedConfig(),
    daemons: [createRemoteDaemonEntry(host, daemon)],
  };
}
