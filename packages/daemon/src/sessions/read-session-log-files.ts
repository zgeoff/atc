import type { SessionLogSpec } from '@atc/plugin-api';
import type { AgentSessionID } from '@atcx/contract';
import type { LogFolder, LogHost } from './create-log-host';
import { isSafeLogName } from './is-safe-log-name';
import type { LogFileEntry } from './parse-log-listing';
import { pickMainLog } from './pick-main-log';

export interface SessionLogFile {
  readonly name: string;
  readonly size: number;

  // The conversation the file holds, or null for a file that is no conversation.
  readonly thread: string | null;
}

export interface SessionLogRequest {
  readonly home: string;
  readonly agentSessionID: AgentSessionID;
}

export interface SessionLogFiles {
  // The folder that every name is relative to: the one that holds the main log.
  readonly where: LogFolder;
  readonly files: readonly SessionLogFile[];
}

// An agent session id is a name, never a path: letters, digits, dash and underscore.
const AGENT_SESSION_ID = /^[A-Za-z0-9][\w-]{0,127}$/u;

export function isLogSessionID(agentSessionID: string): agentSessionID is AgentSessionID {
  return AGENT_SESSION_ID.test(agentSessionID);
}

// Finds the session's logs from its agent session id, inside the folders the agent's spec names
// under the given home. It lists only regular files, and keeps the main log, and the files in the
// folder beside it that the spec allows.
export async function readSessionLogFiles(
  host: LogHost,
  spec: SessionLogSpec,
  request: SessionLogRequest,
): Promise<SessionLogFiles | null> {
  if (
    !isLogSessionID(request.agentSessionID) ||
    !spec.searchFolders.every((search) => isSafeLogName(search.folder))
  ) {
    return null;
  }

  const listings = await Promise.all(
    spec.searchFolders.map(async (search) => {
      const listed = await host.listFiles(
        { home: request.home, folder: search.folder },
        search.depth,
        spec.mainLogPattern(request.agentSessionID),
      );

      return (listed ?? []).map((entry) => ({
        name: `${search.folder}/${entry.name}`,
        size: entry.size,
      }));
    }),
  );

  const main = pickMainLog(
    listings
      .flat()
      .filter((entry) =>
        spec.isMainLog(entry.name.split('/').at(-1) ?? '', request.agentSessionID),
      ),
  );

  if (main === null) {
    return null;
  }

  const parts = main.name.split('/');
  const mainName = parts.at(-1) ?? '';
  const where = { home: request.home, folder: parts.slice(0, -1).join('/') };
  const siblingFolder = spec.findSiblingFolder(mainName);

  const siblings = await readSiblings(host, spec, where, siblingFolder);

  const named = [
    { name: mainName, size: main.size },
    ...siblings.map((entry) => ({ name: `${siblingFolder}/${entry.name}`, size: entry.size })),
  ];

  const files = named.map((entry) => ({
    name: entry.name,
    size: entry.size,
    thread: spec.findThread(entry.name, mainName),
  }));

  return { where, files };
}

async function readSiblings(
  host: LogHost,
  spec: SessionLogSpec,
  where: LogFolder,
  siblingFolder: string | null,
): Promise<LogFileEntry[]> {
  if (siblingFolder === null || !isSafeLogName(siblingFolder)) {
    return [];
  }

  const listed = await host.listFiles(
    { home: where.home, folder: `${where.folder}/${siblingFolder}` },
    spec.siblingDepth,
    '*',
  );

  return (listed ?? [])
    .filter((entry) => spec.isSiblingLog(entry.name))
    .toSorted((left, right) => left.name.localeCompare(right.name));
}
