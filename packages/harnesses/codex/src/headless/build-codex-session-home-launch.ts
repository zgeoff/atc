// The owner's sign-in, its lock, config, instructions, skills, rules and thread store. A linked
// thread store lets a headless turn resume a terminal's thread, and the session's logs stay where
// atc reads them. Codex follows a linked auth.json when it saves a refreshed token.
const LINKED_NAMES = [
  'auth.json',
  'auth.lock',
  'config.toml',
  'AGENTS.md',
  'skills',
  'rules',
  'sessions',
];

const SESSION_HOME_SCRIPT = [
  '( umask 077 && mkdir -p "$1" )',
  `owner="\${CODEX_HOME:-$HOME/.codex}"`,
  `for name in ${LINKED_NAMES.join(' ')}; do ln -sfn "$owner/$name" "$1/$name" || exit 1; done`,
  'CODEX_HOME="$1"',
  'export CODEX_HOME',
  'shift',
  'exec "$@"',
].join(' && ');

// Runs argv with a Codex home of the session's own, which links the owner's home that CODEX_HOME,
// or else ~/.codex, names on the host.
export function buildCodexSessionHomeLaunch(
  home: string,
  argv: readonly string[],
): { readonly bin: string; readonly args: readonly string[] } {
  return { bin: 'sh', args: ['-c', SESSION_HOME_SCRIPT, 'sh', home, ...argv] };
}
