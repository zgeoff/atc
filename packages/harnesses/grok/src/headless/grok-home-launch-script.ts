// Run as `sh -c SCRIPT sh <session home> <owner home> <session skills> <grok> <args…>`. A Grok
// terminal of the same session finds the conversation through the linked session store, and a
// session skill shadows the owner's skill of the same name.
export const GROK_HOME_LAUNCH_SCRIPT = `set -e
umask 077
mkdir -p "$1"
ln -sfn "$2/auth.json" "$1/auth.json"
ln -sfn "$2/config.toml" "$1/config.toml"
mkdir -p "$2/sessions"
if [ ! -e "$1/sessions" ]; then
  ln -s "$2/sessions" "$1/sessions"
fi
mkdir -p "$1/skills"
for skill in "$3"/* "$2"/skills/* "$2"/skills/.[!.]*; do
  name=\${skill##*/}
  if [ -e "$skill" ] && [ ! -e "$1/skills/$name" ] && [ ! -L "$1/skills/$name" ]; then
    ln -s "$skill" "$1/skills/$name"
  fi
done
shift 3
exec "$@"
`;
