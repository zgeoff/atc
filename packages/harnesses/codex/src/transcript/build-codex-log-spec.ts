import type { LogHomeRequest, SessionLogSpec } from '@atc/plugin-api';
import { CODEX_HOME_FOLDER } from '../guest-launch/build-codex-guest-launch';
import { parseCodexFullLine } from './parse-codex-full-line';

// Codex keeps a session's log at sessions/<year>/<month>/<day>/rollout-<time>-<id>.jsonl and
// nothing else of the session beside it. An archived session moves to archived_sessions, and a
// cold log may be compressed to the same name with .zst after it.
export function buildCodexLogSpec(
  resolveLocalHome: () => string,
  entryHome?: string,
): SessionLogSpec {
  return {
    resolveHome: (request) =>
      request.isRemote ? resolveRemoteHome(request) : (entryHome ?? resolveLocalHome()),
    searchFolders: [
      { folder: 'sessions', depth: 4 },
      { folder: 'archived_sessions', depth: 4 },
    ],
    mainLogPattern: (id) => `rollout-*-${id}.jsonl*`,
    isMainLog: (fileName, id) =>
      fileName.startsWith('rollout-') &&
      (fileName.endsWith(`-${id}.jsonl`) || fileName.endsWith(`-${id}.jsonl.zst`)),
    findSiblingFolder: () => null,
    siblingDepth: 0,
    isSiblingLog: () => false,
    findThread: (relativeName, mainLogName) => (relativeName === mainLogName ? 'main' : null),
    parseFullLine: parseCodexFullLine,
  };
}

// A remote log is read only from the home folder atc made, and the stored home only confirms that
// atc launched the session there.
function resolveRemoteHome(request: LogHomeRequest): string | null {
  if (request.guestSessionDirectory === null) {
    return null;
  }

  const planned = `${request.guestSessionDirectory}/${CODEX_HOME_FOLDER}`;

  return request.agentHome === planned ? planned : null;
}
