import type { MessageBridgeHost } from '@atc/plugin-api';
import { AppServerError } from './app-server-error';
import { INVALID_REQUEST_CODE } from './constants';
import type { AppServerConnection } from './create-app-server-connection';
import type { UnconfirmedSends } from './create-unconfirmed-sends';
import { NOTICE_PREFIX } from './notice-prefix';
import { readThreadTurns } from './read-thread-turns';

export interface TakenNoticesRead {
  readonly conn: AppServerConnection;
  readonly unconfirmed: Pick<UnconfirmedSends, 'collectMessages' | 'findThread'>;
  readonly host: Pick<MessageBridgeHost, 'log'>;
}

// The ids of the notices whose send got no answer although their thread took them. A notice whose
// thread has no history to read counts as not taken, so the session still gets the answer.
export async function readTakenNotices(read: TakenNoticesRead): Promise<string[]> {
  const byThread = Map.groupBy(
    read.unconfirmed.collectMessages().filter((send) => send.startsWith(NOTICE_PREFIX)),
    (send) => read.unconfirmed.findThread(send) ?? '',
  );

  const taken: string[] = [];

  for (const [thread, sends] of byThread) {
    try {
      const turns = await readThreadTurns(
        read.conn,
        thread,
        sends.map((id) => ({ id })),
      );

      const held = new Set(turns.flatMap((turn) => turn.items.map((item) => item.clientId)));

      taken.push(
        ...sends.filter((send) => held.has(send)).map((send) => send.slice(NOTICE_PREFIX.length)),
      );
    } catch (error) {
      if (!(error instanceof AppServerError) || error.code !== INVALID_REQUEST_CODE) {
        throw error;
      }

      read.host.log(
        `codex app server: the history of thread ${thread} did not read, so its unconfirmed notices are sent again (${String(error)})`,
      );
    }
  }

  return taken;
}
