import type { SessionLogSpec } from '@atc/plugin-api';
import { parseCodexFullLine } from './parse-codex-full-line';

// Codex keeps a session's log at sessions/<year>/<month>/<day>/rollout-<time>-<id>.jsonl and
// nothing else of the session beside it.
export function buildCodexLogSpec(resolveLocalHome: () => string): SessionLogSpec {
  return {
    resolveHome: (request) =>
      request.isRemote ? (request.agentHome ?? null) : (request.agentHome ?? resolveLocalHome()),
    searchFolder: 'sessions',
    searchDepth: 4,
    mainLogPattern: (id) => `rollout-*-${id}.jsonl`,
    isMainLog: (fileName, id) =>
      fileName.startsWith('rollout-') && fileName.endsWith(`-${id}.jsonl`),
    findSiblingFolder: () => null,
    siblingDepth: 0,
    isSiblingLog: () => false,
    findThread: (relativeName, mainLogName) => (relativeName === mainLogName ? 'main' : null),
    parseFullLine: parseCodexFullLine,
  };
}
