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

// Codex cannot make a folder through a link whose target is missing, so a fresh owner's home would
// lose the first turn's thread. Codex makes these folders in its own home on first use anyway.
const OWNER_FOLDERS = ['sessions', 'skills', 'rules'];

const SESSION_HOME_SCRIPT = [
  '( umask 077 && mkdir -p "$1" )',
  `owner="\${CODEX_HOME:-$HOME/.codex}"`,
  `mkdir -p ${OWNER_FOLDERS.map((name) => `"$owner/${name}"`).join(' ')}`,
  `for name in ${LINKED_NAMES.join(' ')}; do ln -sfn "$owner/$name" "$1/$name" || exit 1; done`,

  // Each profile that --profile names is a file beside the owner's config.
  `for profile in "$owner"/*.config.toml; do [ ! -e "$profile" ] || ln -sfn "$profile" "$1/\${profile##*/}" || exit 1; done`,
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
