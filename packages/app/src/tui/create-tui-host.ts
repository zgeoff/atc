import { bootDaemonClient, logClientEvent, restartDaemonAtSocket } from '@atc/lifecycle';
import type { LifecycleHost } from '@atc/lifecycle';
import type { TUIHost } from '@atc/tui';
import { loadReportedConfig } from '../config/load-reported-config';
import { loadShippedConfig } from '../plugins/load-shipped-config';
import { createRemoteDaemonEntry } from '../remote-daemon/create-remote-daemon-entry';
import type { OpenListingCache } from './types';

// `writeLine` writes to the terminal before the client draws on it, so its lines show again when the
// client quits.
export function createTUIHost(
  host: LifecycleHost,
  openListingCache: OpenListingCache,
  writeLine: (line: string) => void,
): TUIHost {
  const config = loadReportedConfig(writeLine);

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
      ...[...config.daemons.values()].map((daemon) =>
        createRemoteDaemonEntry(host, daemon, openListingCache),
      ),
    ],
  };
}
