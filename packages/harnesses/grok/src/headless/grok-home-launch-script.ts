// Run as `sh -c SCRIPT sh <session home> <owner home> <grok> <args…>`. A link, never a copy, keeps
// the session on the owner's sign-in after Grok refreshes its token.
export const GROK_HOME_LAUNCH_SCRIPT = `set -e
umask 077
mkdir -p "$1"
ln -sfn "$2/auth.json" "$1/auth.json"
ln -sfn "$2/config.toml" "$1/config.toml"
shift 2
exec "$@"
`;
