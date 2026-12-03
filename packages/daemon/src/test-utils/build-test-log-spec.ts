import type { SessionLogSpec } from '@atc/plugin-api';

// A log spec for tests: the main log is <id>.jsonl under projects/<folder>, and the files in
// <id>/notes are its other logs. A line is JSON with a role and a text.
export function buildTestLogSpec(home: string): SessionLogSpec {
  return {
    resolveHome: (request) => (request.isRemote ? request.guestSessionDirectory : home),
    searchFolder: 'projects',
    searchDepth: 2,
    mainLogPattern: (id) => `${id}.jsonl`,
    isMainLog: (fileName, id) => fileName === `${id}.jsonl`,
    findSiblingFolder: (mainLogName) => mainLogName.replace(/\.jsonl$/u, ''),
    siblingDepth: 2,
    isSiblingLog: (name) => /^notes\/[\w-]+\.jsonl$/u.test(name),
    findThread: (name, mainLogName) =>
      name === mainLogName
        ? 'main'
        : (/^[\w-]+\/notes\/(?<thread>[\w-]+)\.jsonl$/u.exec(name)?.groups?.['thread'] ?? null),
    parseFullLine: (line, thread) => {
      try {
        const parsed: unknown = JSON.parse(line);

        if (typeof parsed !== 'object' || parsed === null) {
          return null;
        }

        const text: unknown = Reflect.get(parsed, 'text');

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
