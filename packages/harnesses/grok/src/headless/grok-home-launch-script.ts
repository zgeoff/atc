// Run as `sh -c SCRIPT sh <session home> <owner home> <grok> <args…>`. The links keep the session
// on the owner's sign-in and session store, which the script makes when missing, so a Grok terminal
// of the same session finds the conversation.
export const GROK_HOME_LAUNCH_SCRIPT = `set -e
umask 077
mkdir -p "$1"
ln -sfn "$2/auth.json" "$1/auth.json"
ln -sfn "$2/config.toml" "$1/config.toml"
mkdir -p "$2/sessions"
if [ ! -e "$1/sessions" ]; then
  ln -s "$2/sessions" "$1/sessions"
fi
shift 2
exec "$@"
`;
