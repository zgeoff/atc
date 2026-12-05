import type { SessionLogSpec } from '@atc/plugin-api';

// A log spec for tests: the main log is <id>.jsonl under projects/<folder>, and the files in
// <id>/notes are its other logs. A line is JSON with a text, or a result.
export function buildTestLogSpec(home: string): SessionLogSpec {
  return {
    resolveHome: (request) => (request.isRemote ? request.guestSessionDirectory : home),
    searchFolders: [{ folder: 'projects', depth: 2 }],
    mainLogPattern: (id) => `${id}.jsonl`,
    isMainLog: (fileName, id) => fileName === `${id}.jsonl`,
    findSiblingFolder: (mainLogName) => mainLogName.replace(/\.jsonl$/u, ''),
    siblingDepth: 2,
    isSiblingLog: (name) => /^(?:notes\/[\w-]+\.jsonl|results\/[\w-]+\.txt)$/u.test(name),
    findThread: (name, mainLogName) =>
      name === mainLogName
        ? 'main'
        : (/^[\w-]+\/notes\/(?<thread>[\w-]+)\.jsonl$/u.exec(name)?.groups?.['thread'] ?? null),
    findStoredOutput: (text) =>
      /^stored (?<name>results\/[\w-]+\.txt)$/u.exec(text)?.groups?.['name'] ?? null,
    parseFullLine: (line, thread) => {
      try {
        const parsed: unknown = JSON.parse(line);

        if (typeof parsed !== 'object' || parsed === null) {
          return null;
        }

        const text: unknown = Reflect.get(parsed, 'text');
        const result: unknown = Reflect.get(parsed, 'result');

        if (typeof result === 'string') {
          return {
            thread,
            role: 'user',
            at: null,
            blocks: [{ type: 'tool_result', toolUseID: 't-1', text: result, isError: false }],
            truncated: false,
          };
        }

        return typeof text === 'string'
          ? {
              thread,
              role: 'assistant',
              at: null,
              blocks: [{ type: 'text', text }],
              truncated: false,
            }
          : null;
      } catch {
        return null;
      }
    },
  };
}
