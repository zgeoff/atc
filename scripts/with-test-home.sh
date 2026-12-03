#!/usr/bin/env bash
# Runs a command with HOME, XDG_RUNTIME_DIR, the XDG config, data, state,
# and cache homes, GROK_HOME, and CODEX_HOME set to a fresh temporary
# directory before the command's process starts, so
# Bun's os.homedir(), atc's config and state paths, its sockets, the agent
# homes, the real claude CLI's own files, and the git config a test's git
# reads all land there instead of the user's. It removes every variable atc sets for a session it
# hosts, so nothing reports to a live daemon from an enclosing session, and an inherited
# CLAUDE_CONFIG_DIR, so the Claude config folder resolves inside the home too.
# It removes the variables a Codex tool's process inherits, which the hook reporter
# reads as the mark of a nested harness. It keeps every other variable, ATC_BIN included.
# On exit it kills each process still running in the directory and removes the
# directory, and at start it does the same for each directory of a run that a
# kill stopped.
# With ATC_TEST_HOME_ROOT set to an existing directory, it uses that directory's home and runtime
# folders in place of a fresh one, and leaves the directory for its owner to remove. The test
# isolation check sets it, so its canary files sit in the home the suite runs in.
# It also sets ATC_CLI_ENTRY and ATC_GATEWAY_ENTRY to the source entries of
# the atc and atc-gateway commands, so a shared test helper that runs either
# finds it without knowing where the app package sits.
set -euo pipefail

repo=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)

# macOS sets TMPDIR with a trailing slash; trimming it keeps every exported
# path in the normalized form the preload compares against.
tmp="${TMPDIR:-/tmp}"

# A run that a kill stopped never reached its exit trap, so its directory and
# the processes it started are still there. A plugin's own workspace holds no
# sweep. A failed sweep leaves the leftovers, and the run goes on.
if [ -f "$repo/scripts/remove-stale-test-homes.ts" ]; then
  bun "$repo/scripts/remove-stale-test-homes.ts" "${tmp%/}" ||
    echo 'with-test-home: the sweep of stale test homes failed; this run goes on' >&2
fi

if [ -n "${ATC_TEST_HOME_ROOT:-}" ]; then
  root="$ATC_TEST_HOME_ROOT"
  owned=0
else
  root=$(mktemp -d "${tmp%/}/atc-test-home-XXXXXX")
  echo "$$" > "$root/owner.pid"
  owned=1
fi

# A daemon or agent stand-in that a test failed to stop holds the run's
# ATC_TEST_HOME, and dies with the run.
remove_root() {
  if [ -f "$repo/scripts/stop-test-home-processes.ts" ]; then
    bun "$repo/scripts/stop-test-home-processes.ts" "$root" || true
  fi
  if [ "$owned" -eq 1 ]; then
    rm -rf "$root"
  fi
}
trap remove_root EXIT

mkdir -p "$root/home" "$root/runtime"
chmod 700 "$root/runtime"

# atc refuses a listener token file that other users can open, so every file a
# test writes starts owner-only, as a token file on a real host does.
umask 077

# A mise shim, such as the node that `#!/usr/bin/env node` finds, reads its
# installs, config and trust records from the XDG homes, and refuses to run
# from a moved home. These keep mise on the user's own directories.
export MISE_CONFIG_DIR="${MISE_CONFIG_DIR:-${XDG_CONFIG_HOME:-$HOME/.config}/mise}"
export MISE_DATA_DIR="${MISE_DATA_DIR:-${XDG_DATA_HOME:-$HOME/.local/share}/mise}"
export MISE_STATE_DIR="${MISE_STATE_DIR:-${XDG_STATE_HOME:-$HOME/.local/state}/mise}"
export MISE_CACHE_DIR="${MISE_CACHE_DIR:-${XDG_CACHE_HOME:-$HOME/.cache}/mise}"

export HOME="$root/home"
export XDG_RUNTIME_DIR="$root/runtime"
export XDG_CONFIG_HOME="$root/home/.config"
export XDG_DATA_HOME="$root/home/.local/share"
export XDG_STATE_HOME="$root/home/.local/state"
export XDG_CACHE_HOME="$root/home/.cache"
export GROK_HOME="$root/home/.grok"
export CODEX_HOME="$root/home/.codex"
export ATC_TEST_HOME="$root"
export ATC_CLI_ENTRY="$repo/packages/app/src/cli.ts"
export ATC_GATEWAY_ENTRY="$repo/packages/app/src/gateway.ts"
unset ATC_TEST_HOME_ROOT
unset ATC_SESSION_ID ATC_SOCKET ATC_BRIDGE ATC_OUTBOX ATC_SESSION_RECORD AUTO_MODE_SCOPE_FILE CLAUDE_CONFIG_DIR
unset CODEX_THREAD_ID CODEX_SESSION_ID CODEX_TOOL_CALL_ID

# One migrated state database per run, which each test that opens one copies.
# A plugin's own workspace holds no store and no script to migrate one, and
# its tests open no state database.
if [ -f "$repo/scripts/create-state-template.ts" ]; then
  export ATC_TEST_STATE_TEMPLATE="$root/state-template.db"
  bun "$repo/scripts/create-state-template.ts" "$ATC_TEST_STATE_TEMPLATE"
fi

"$@"
