#!/usr/bin/env bash
# Runs each SDK probe scenario in a network namespace with only loopback up, so the Claude Code
# binary reaches the local fake and nothing else. Usage: run-sdk-probes.sh <sdk-dir> [scenario...]
set -euo pipefail

sdk_dir="$1"
shift
here="$(cd "$(dirname "$0")" && pwd)"
scenarios=("$@")

if [ "${#scenarios[@]}" -eq 0 ]; then
  scenarios=(plain structured-ok structured-bad schema-2020 schema-union resume abort-resume perms)
fi

mkdir -p "$here/runs"

for scenario in "${scenarios[@]}"; do
  scratch="/tmp/agent-session-facts/sdk-$scenario"
  rm -rf "$scratch"
  timeout 180 unshare -rn sh -c "ip link set lo up && bun '$here/sdk-probe.ts' '$sdk_dir' '$scenario' '$scratch'" \
    | grep -v '"stderr"' > "$here/runs/sdk-$scenario.ndjson" || true
  echo "$scenario: $(wc -l < "$here/runs/sdk-$scenario.ndjson") lines"
done
