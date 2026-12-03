import type { LogHomeRequest, SessionLogSpec } from '@atc/plugin-api';
import { CLAUDE_CONFIG_FOLDER } from '../guest/claude-config-folder';
import { parseClaudeFullLine } from './parse-claude-full-line';

// Only a subagent log and a tool result leave the session folder. Claude names a tool result for
// its call id, toolu_ and letters or a short lowercase id with a digit, so any other name stays
// behind, as does a name that reads as a credential, a config or a setting.
const SIBLING_LOG =
  /^(?:subagents\/agent-[\w-]+\.jsonl|tool-results\/(?:toolu_[A-Za-z0-9]+|(?=[a-z]*\d)[a-z0-9]{6,16})\.(?:txt|json|jsonl))$/u;

const PRIVATE_NAME = /auth|credential|config|setting|secret|token|password|key|cert|private/iu;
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
    isSiblingLog: (relativeName) =>
      SIBLING_LOG.test(relativeName) && !PRIVATE_NAME.test(relativeName),
    findThread: (relativeName, mainLogName) =>
      relativeName === mainLogName
        ? 'main'
        : (SUBAGENT_LOG.exec(relativeName)?.groups?.['thread'] ?? null),
    parseFullLine: parseClaudeFullLine,
  };
}
