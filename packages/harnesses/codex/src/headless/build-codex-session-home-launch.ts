// The owner's sign-in, its lock, config, hooks, instructions, rules and thread store. A linked
// thread store lets a headless turn resume a terminal's thread, and the session's logs stay where
// atc reads them. Codex follows a linked auth.json when it saves a refreshed token.
const LINKED_NAMES = [
  'auth.json',
  'auth.lock',
  'config.toml',
  'hooks.json',
  'AGENTS.md',
  'rules',
  'sessions',
];

// Codex cannot make a folder through a link whose target is missing, so a fresh owner's home would
// lose the first turn's thread. Codex makes these folders in its own home on first use anyway.
const OWNER_FOLDERS = ['sessions', 'skills'];

// The skills folder is the session's own, so a session skill never lands in the owner's home: it
// links the session's skills, then each of the owner's that no session skill shadows.
const SESSION_HOME_SCRIPT = [
  '( umask 077 && mkdir -p "$1" )',
  `owner="\${CODEX_HOME:-$HOME/.codex}"`,
  `mkdir -p ${OWNER_FOLDERS.map((name) => `"$owner/${name}"`).join(' ')}`,
  `for name in ${LINKED_NAMES.join(' ')}; do ln -sfn "$owner/$name" "$1/$name" || exit 1; done`,

  // Each profile that --profile names is a file beside the owner's config.
  `for profile in "$owner"/*.config.toml; do [ ! -e "$profile" ] || ln -sfn "$profile" "$1/\${profile##*/}" || exit 1; done`,
  '{ [ ! -L "$1/skills" ] || rm "$1/skills"; }',
  'mkdir -p "$1/skills"',
  `for skill in "$2"/* "$owner"/skills/* "$owner"/skills/.[!.]*; do [ ! -e "$skill" ] || [ -e "$1/skills/\${skill##*/}" ] || [ -L "$1/skills/\${skill##*/}" ] || ln -s "$skill" "$1/skills/\${skill##*/}" || exit 1; done`,
  'CODEX_HOME="$1"',
  'export CODEX_HOME',
  'shift 2',
  'exec "$@"',
].join(' && ');

// Runs argv with a Codex home of the session's own, which links the owner's home that CODEX_HOME,
// or else ~/.codex, names on the host, and holds the skills in the session's skills folder beside
// the owner's.
export function buildCodexSessionHomeLaunch(
  home: string,
  skills: string,
  argv: readonly string[],
): { readonly bin: string; readonly args: readonly string[] } {
  return { bin: 'sh', args: ['-c', SESSION_HOME_SCRIPT, 'sh', home, skills, ...argv] };
}
