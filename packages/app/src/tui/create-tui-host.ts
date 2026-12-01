import { bootDaemonClient, logClientEvent, restartDaemonAtSocket } from '@atc/lifecycle';
import type { LifecycleHost } from '@atc/lifecycle';
import type { TUIHost } from '@atc/tui';
import { loadShippedConfig } from '../plugins/load-shipped-config';
import { createRemoteDaemonEntry } from '../remote-daemon/create-remote-daemon-entry';
import { openListingCache } from './open-listing-cache';

export function createTUIHost(host: LifecycleHost): TUIHost {
  const config = loadShippedConfig();

  return {
    logEvent: logClientEvent,
    readConfig: () => loadShippedConfig(),
    daemons: [
      {
        name: null,
        bootDaemon: (options) => bootDaemonClient(host, options),
        restartDaemon: (socketPath) => restartDaemonAtSocket(host, socketPath),
        listingCache: openListingCache(host.paths.listingCacheFile),
      },
      ...[...config.daemons.values()].map((daemon) => createRemoteDaemonEntry(host, daemon)),
    ],
  };
}
