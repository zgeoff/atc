export interface SessionHome {
  // The variable that names the agent's home, such as CODEX_HOME.
  readonly variable: string;

  // The agent's home under $HOME when the variable is unset, such as .codex.
  readonly defaultFolder: string;

  readonly home: string;

  // null takes the home the variable names on the session's host.
  readonly owner: string | null;

  // The folder whose entries are the session's own skills.
  readonly skills: string;
}

// The agent can't make a folder through a link whose target is missing, so the script makes the
// owner's sessions folder; otherwise a fresh owner's home would keep the session's conversations
// where atc doesn't read them.
const SESSION_HOME_LAUNCH_SCRIPT = `set -e
umask 077
home=$2
owner=$3
skills=$4
[ -n "$owner" ] || owner=$(printenv "$1") || true
[ -n "$owner" ] || owner="$HOME/$5"
case $owner in /*) ;; *) owner="$PWD/$owner" ;; esac
mkdir -p "$home" "$owner/sessions"
[ ! -L "$home/skills" ] || rm "$home/skills"
mkdir -p "$home/skills"
for entry in "$owner"/* "$owner"/.[!.]*; do
  name=\${entry##*/}
  if [ "$name" != skills ] && { [ -e "$entry" ] || [ -L "$entry" ]; } && [ ! -e "$home/$name" ] && [ ! -L "$home/$name" ]; then
    ln -s "$entry" "$home/$name"
  fi
done
for entry in "$skills"/* "$owner"/skills/* "$owner"/skills/.[!.]*; do
  name=\${entry##*/}
  if [ -e "$entry" ] && [ ! -e "$home/skills/$name" ] && [ ! -L "$home/skills/$name" ]; then
    ln -s "$entry" "$home/skills/$name"
  fi
done
export "$1=$home"
shift 5
exec "$@"
`;

// Runs argv with an agent home of the session's own, which links each entry of the owner's home
// but skills, and holds the session's skills, then each of the owner's that no session skill
// shadows. An empty owner means the home the variable names, or the default folder under $HOME.
export function buildSessionHomeLaunch(
  sessionHome: SessionHome,
  argv: readonly string[],
): { readonly bin: string; readonly args: readonly string[] } {
  return {
    bin: 'sh',
    args: [
      '-c',
      SESSION_HOME_LAUNCH_SCRIPT,
      'sh',
      sessionHome.variable,
      sessionHome.home,
      sessionHome.owner ?? '',
      sessionHome.skills,
      sessionHome.defaultFolder,
      ...argv,
    ],
  };
}
