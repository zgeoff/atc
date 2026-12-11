import { existsSync, mkdirSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { HarnessRelay, SessionStore } from '@atc/plugin-api';
import type { FullTranscriptRow, SessionID } from '@atcx/contract';
import { toSessionID } from '@atcx/contract';
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import type { Cursor, EntryRecord } from '@earendil-works/pi-durable';
import { ROOT_CONVERSATION_ID } from '@earendil-works/pi-durable';
import { SqliteStorage } from '@earendil-works/pi-durable/storage/sqlite';
import { parseStorageHello } from '../storage/parse-storage-hello';
import { PI_DURABLE_VERSION } from '../storage/pi-durable-version';
import type { StorageHelloAnswer } from '../types';
import { collectPiTranscriptRows } from './collect-pi-transcript-rows';
import { openBunSqliteDatabase } from './open-bun-sqlite-database';
import { serveStorageConnection } from './serve-storage-connection';

interface PiSessionStoreOptions {
  readonly stateDir: string;

  // How long a store with no connection stays open.
  readonly idleMs: number;
}

export interface PiSessionStore extends SessionStore {
  // The rows of the session's root conversation, oldest first; none for a session with no store.
  readonly readTranscript: (session: SessionID) => Promise<readonly FullTranscriptRow[]>;
}

interface OpenStore {
  readonly storage: Promise<SqliteStorage>;
  connection: HarnessRelay | null;
  idleTimer: ReturnType<typeof setTimeout> | null;
}

// The daemon's side of each `pi` session's store: one SQLite file per session, which only the
// daemon opens, served to the host of the session's current turn alone.
export function createPiSessionStore(options: PiSessionStoreOptions): PiSessionStore {
  const stores = new Map<SessionID, OpenStore>();

  const getStoreFolder = (session: SessionID): string => join(options.stateDir, 'pi', session);

  const getStorePath = (session: SessionID): string =>
    join(getStoreFolder(session), 'store.sqlite');

  const openStore = (session: SessionID): OpenStore => {
    const found = stores.get(session);

    if (found !== undefined) {
      return found;
    }

    const folder = getStoreFolder(session);

    mkdirSync(folder, { recursive: true, mode: 0o700 });

    const opened: OpenStore = {
      storage: openSqliteStorage(getStorePath(session)),
      connection: null,
      idleTimer: null,
    };

    stores.set(session, opened);

    return opened;
  };

  const closeStore = async (session: SessionID): Promise<void> => {
    const store = stores.get(session);

    if (store === undefined) {
      return;
    }

    stores.delete(session);

    clearIdleTimer(store);
    store.connection?.close();

    try {
      const storage = await store.storage;

      await storage.close(BACKGROUND_CONTEXT);
    } catch {
      // A store that failed to open holds nothing to close.
    }
  };

  const scheduleIdleClose = (session: SessionID, store: OpenStore): void => {
    clearIdleTimer(store);

    store.idleTimer = setTimeout(() => {
      if (stores.get(session) === store && store.connection === null) {
        void closeStore(session);
      }
    }, options.idleMs);

    store.idleTimer.unref();
  };

  return {
    openConnection: (firstLine, relay, turns) => {
      const hello = parseStorageHello(firstLine);

      if (hello === null) {
        return false;
      }

      const session = toSessionID(hello.session);

      if (hello.piDurable !== PI_DURABLE_VERSION) {
        refuseConnection(relay, { kind: 'pi-storage-refused', reason: 'version' });

        return true;
      }

      const isCurrent = () => turns.isCurrent(session, hello.turn, hello.token);

      if (!isCurrent()) {
        refuseConnection(relay, { kind: 'pi-storage-refused', reason: 'stale_turn' });

        return true;
      }

      const store = openStore(session);
      const previous = store.connection;

      store.connection = relay;

      clearIdleTimer(store);
      previous?.close();

      relay.onClose(() => {
        if (store.connection === relay) {
          store.connection = null;

          scheduleIdleClose(session, store);
        }
      });

      serveStorageConnection({ relay, storage: store.storage, isCurrent });
      void writeAnswer(relay, { kind: 'pi-storage-welcome' });

      return true;
    },

    readTranscript: async (session) => {
      if (!stores.has(session) && !existsSync(getStorePath(session))) {
        return [];
      }

      const store = openStore(session);

      if (store.connection === null) {
        scheduleIdleClose(session, store);
      }

      const storage = await store.storage;
      const entries = await readRootEntries(storage);

      return collectPiTranscriptRows(entries);
    },

    removeStore: async (session) => {
      await closeStore(session);
      await rm(getStoreFolder(session), { recursive: true, force: true });
    },

    close: async () => {
      await Promise.all([...stores.keys()].map((session) => closeStore(session)));
    },
  };
}

// A file that fails to open fails the store's calls, never the connection's hello.
function openSqliteStorage(path: string): Promise<SqliteStorage> {
  return new Promise((resolve) => {
    resolve(SqliteStorage.open(openBunSqliteDatabase(path)));
  });
}

function clearIdleTimer(store: OpenStore): void {
  if (store.idleTimer !== null) {
    clearTimeout(store.idleTimer);

    store.idleTimer = null;
  }
}

function refuseConnection(relay: HarnessRelay, answer: StorageHelloAnswer): void {
  void writeAnswer(relay, answer);
  relay.close();
}

// A host that left before its answer gets none.
async function writeAnswer(relay: HarnessRelay, answer: StorageHelloAnswer): Promise<void> {
  try {
    await relay.writeLine(JSON.stringify(answer));
  } catch {
    // The connection closed first.
  }
}

const ENTRY_PAGE = 500;

async function readRootEntries(storage: SqliteStorage): Promise<EntryRecord[]> {
  const entries: EntryRecord[] = [];
  let cursor: Cursor | undefined;

  // A host that left before its first prompt leaves a store with no root conversation, and the
  // scan refuses an unknown conversation.
  if ((await storage.conversation(ROOT_CONVERSATION_ID, BACKGROUND_CONTEXT)) === undefined) {
    return entries;
  }

  do {
    const page = await storage.scanEntries(
      { conversationId: ROOT_CONVERSATION_ID, order: 'ascending' },
      ENTRY_PAGE,
      cursor,
      BACKGROUND_CONTEXT,
    );

    entries.push(...page.items);

    cursor = page.next;
  } while (cursor !== undefined);

  return entries;
}
