import type { LogHomeRequest, SessionLogSpec } from '@atc/plugin-api';
import { CLAUDE_CONFIG_FOLDER } from '../guest/claude-config-folder';
import { parseClaudeFullLine } from './parse-claude-full-line';

const SIBLING_LOG = /^(?:subagents|tool-results)(?:\/[\w-][\w.-]*){1,2}$/u;
const SUBAGENT_LOG = /^[\w-]+\/subagents\/(?<thread>agent-[\w-]+)\.jsonl$/u;

// Claude keeps a session's log at projects/<folder named for the directory>/<id>.jsonl, and the
// subagent logs and tool results in the folder beside it, named for the id.
export function buildClaudeLogSpec(resolveLocalHome: () => string): SessionLogSpec {
  const resolveHome = (request: LogHomeRequest): string | null => {
    if (!request.isRemote) {
      return resolveLocalHome();
    }

    // A launch that sets no config folder leaves Claude its own, which atc resolved at spawn.
    if (request.agentHome !== undefined) {
      return request.agentHome;
    }

    return request.guestSessionDirectory === null
      ? null
      : `${request.guestSessionDirectory}/${CLAUDE_CONFIG_FOLDER}`;
  };

  return {
    resolveHome,
    searchFolder: 'projects',
    searchDepth: 2,
    mainLogPattern: (id) => `${id}.jsonl`,
    isMainLog: (fileName, id) => fileName === `${id}.jsonl`,
    findSiblingFolder: (mainLogName) =>
      mainLogName.endsWith('.jsonl') ? mainLogName.slice(0, -'.jsonl'.length) : null,
    siblingDepth: 3,
    isSiblingLog: (relativeName) => SIBLING_LOG.test(relativeName),
    findThread: (relativeName, mainLogName) =>
      relativeName === mainLogName
        ? 'main'
        : (SUBAGENT_LOG.exec(relativeName)?.groups?.['thread'] ?? null),
    parseFullLine: parseClaudeFullLine,
  };
}
