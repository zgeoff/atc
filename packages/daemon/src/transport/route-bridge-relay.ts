import type { HarnessRelay } from '@atc/plugin-api';
import { parsePeerLine } from './parse-peer-line';

interface BridgeRoutes {
  // Takes a connection whose first line is a session store's hello, and false for any other. The
  // store reads its lines from the second on, as the reporter socket hands them.
  readonly openStore: (firstLine: string, relay: HarnessRelay) => boolean;
  readonly openBridge: (relay: HarnessRelay) => void;
  readonly openClient: (relay: HarnessRelay) => void;
}

export function routeBridgeRelay(relay: HarnessRelay, routes: BridgeRoutes): void {
  const lineListeners: ((line: string) => void)[] = [];
  const endListeners: (() => void)[] = [];
  let routed = false;

  const routedRelay: HarnessRelay = {
    onLine: (listener) => {
      lineListeners.push(listener);
    },
    onClose: (listener) => {
      relay.onClose(listener);
    },
    onEnd: (listener) => {
      endListeners.push(listener);
    },
    writeLine: (line) => relay.writeLine(line),
    close: () => {
      relay.close();
    },
  };

  relay.onLine((line) => {
    if (!routed) {
      routed = true;

      if (routes.openStore(line, routedRelay)) {
        // A host that has sent its last line has left, and the guest's relay stays open until the
        // daemon closes it, which also frees the store for its idle close.
        endListeners.push(() => {
          relay.close();
        });

        return;
      }

      if (parsePeerLine(line) === null) {
        routes.openBridge(routedRelay);
      } else {
        routes.openClient(routedRelay);
      }
    }

    for (const listener of lineListeners) {
      listener(line);
    }
  });

  relay.onEnd(() => {
    if (!routed) {
      relay.close();

      return;
    }

    for (const listener of endListeners) {
      listener();
    }
  });
}
