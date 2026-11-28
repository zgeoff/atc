import { formatDaemonFailure, sendToDaemon } from '../daemon-link/send-to-daemon';
import type { RequestLinks } from '../daemon-link/send-to-daemon';
import type { DaemonName, SessionKey } from '../fleet/session-key';

export interface DaemonSendsDeps {
  readonly links: RequestLinks;
  readonly showNotice: (text: string) => void;
}

export interface DaemonSends {
  readonly reportFailure: (daemon: DaemonName, error: unknown) => void;

  // sends a request and drops its failure
  readonly sendQuiet: (
    daemon: DaemonName,
    method: string,
    params?: Readonly<Record<string, unknown>>,
  ) => Promise<void>;

  // types into a session, and shows a notice when the daemon cannot take it
  readonly sendInput: (key: SessionKey, data: string) => Promise<void>;
}

export function createDaemonSends(deps: DaemonSendsDeps): DaemonSends {
  const reportFailure = (daemon: DaemonName, error: unknown) => {
    const text = formatDaemonFailure(daemon, error);

    if (text !== null) {
      deps.showNotice(text);
    }
  };

  return {
    reportFailure,

    sendQuiet: async (daemon, method, params) => {
      try {
        await sendToDaemon(deps.links, daemon, method, params);
      } catch {}
    },

    sendInput: async (key, data) => {
      try {
        await sendToDaemon(deps.links, key.daemon, 'session.input', { session: key.id, data });
      } catch (error) {
        reportFailure(key.daemon, error);
      }
    },
  };
}
