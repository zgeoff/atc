import type { LogHomeRequest, SessionLogSpec } from '@atc/plugin-api';
import { CLAUDE_CONFIG_FOLDER } from '../guest/claude-config-folder';
import { parseClaudeFullLine } from './parse-claude-full-line';

// Claude keeps the preview of a large tool result in the log and the whole result in a file.
const STORED_OUTPUT =
  /^<persisted-output>[^]{0,300}?Full output saved to:\s*\S*\/tool-results\/(?<name>[^/\s]+)\s/u;

const SUBAGENT_LOG = /^[\w-]+\/subagents\/(?<thread>agent-[\w-]+)\.jsonl$/u;

// Claude keeps a session's log at projects/<folder named for the directory>/<id>.jsonl, and the
// subagent logs and tool results in the folder beside it, named for the id.
export function buildClaudeLogSpec(resolveLocalHome: () => string): SessionLogSpec {
  // A remote session's log stays in the config folder atc made for it, never in a home that the host
  // reports.
  const resolveHome = (request: LogHomeRequest): string | null => {
    if (!request.isRemote) {
      return resolveLocalHome();
    }

    return request.guestSessionDirectory === null
      ? null
      : `${request.guestSessionDirectory}/${CLAUDE_CONFIG_FOLDER}`;
  };

  return {
    resolveHome,
    searchFolders: [{ folder: 'projects', depth: 2 }],
    mainLogPattern: (id) => `${id}.jsonl`,
    isMainLog: (fileName, id) => fileName === `${id}.jsonl`,
    findSiblingFolder: (mainLogName) =>
      mainLogName.endsWith('.jsonl') ? mainLogName.slice(0, -'.jsonl'.length) : null,
    siblingDepth: 3,
    isSiblingLog,
    findThread: (relativeName, mainLogName) =>
      relativeName === mainLogName
        ? 'main'
        : (SUBAGENT_LOG.exec(relativeName)?.groups?.['thread'] ?? null),
    parseFullLine: parseClaudeFullLine,
    findStoredOutput: (resultText) => {
      const name = STORED_OUTPUT.exec(resultText)?.groups?.['name'];
      const relativeName = name === undefined ? null : `tool-results/${name}`;

      return relativeName !== null && isSiblingLog(relativeName) ? relativeName : null;
    },
  };
}

// Only a subagent log and a tool result leave the session folder. Claude names a tool result for
// its call id, toolu_ and letters, or a short lowercase id with a digit, so any other name stays
// behind, as does a name that reads as a credential, a config or a setting.
const SIBLING_LOG =
  /^(?:subagents\/agent-[\w-]+\.jsonl|tool-results\/(?=[a-z]*\d)[a-z0-9]{6,16}\.(?:txt|json|jsonl))$/u;

// A call id is random letters and digits, so no word in it marks a credential. Bedrock ids carry a
// second underscore: toolu_bdrk_.
const CALL_RESULT_LOG = /^tool-results\/toolu_(?:bdrk_)?[A-Za-z0-9]{1,100}\.(?:txt|json|jsonl)$/u;
const PRIVATE_NAME = /auth|credential|config|setting|secret|token|password|key|cert|private/iu;

function isSiblingLog(relativeName: string): boolean {
  return (
    CALL_RESULT_LOG.test(relativeName) ||
    (SIBLING_LOG.test(relativeName) && !PRIVATE_NAME.test(relativeName))
  );
}
