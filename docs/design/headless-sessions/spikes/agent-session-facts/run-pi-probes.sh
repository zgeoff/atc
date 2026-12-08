#!/usr/bin/env bash
# Runs the pi-durable scenarios and writes one log per scenario to runs/.
# Usage: run-pi-probes.sh <node_modules of an install of pi-durable 1.8.0>
set -uo pipefail

modules="$1"
here="$(cd "$(dirname "$0")" && pwd)"
root=/tmp/agent-session-facts/pi
probe() { timeout 60 bun "$here/pi-probe.ts" "$modules" "$@"; }
# A background writer runs bun directly, so $! is the process that SIGKILL must reach.
probe_bg() { bun "$here/pi-probe.ts" "$modules" "$@" & }
hash_store() { cat "$1" "$1-wal" 2> /dev/null | sha256sum | cut -c1-16; }

rm -rf "$root"
mkdir -p "$root" "$here/runs"

# 1. A kill -9 during a tool call that is not replay-safe, then a reopen.
for tool in slow slow-safe; do
  dir="$root/crash-$tool"
  mkdir -p "$dir"
  {
    probe_bg start "$dir/store.sqlite" "$tool"
    pid=$!
    sleep 4
    kill -9 "$pid"
    wait "$pid" 2> /dev/null
    echo "{\"step\":\"killed the writer with SIGKILL during $tool\"}"
    PI_PROBE_FAST=1 probe reopen "$dir/store.sqlite"
    echo "{\"step\":\"tool runs\",\"runs\":$(wc -l < "$dir/store.sqlite.tool-runs")}"
    probe dump "$dir/store.sqlite"
  } > "$here/runs/pi-crash-$tool.ndjson" 2>&1
done

# 2. A second writer while the first holds the store open mid-run.
dir="$root/second-writer"
mkdir -p "$dir"
{
  probe_bg hold "$dir/store.sqlite"
  first=$!
  sleep 3
  probe ask "$dir/store.sqlite" "from the second writer"
  echo "{\"step\":\"second writer exited $?\"}"
  kill -9 "$first"
  wait "$first" 2> /dev/null
  echo '{"step":"killed the first writer"}'
  PI_PROBE_FAST=1 probe reopen "$dir/store.sqlite"
  probe dump "$dir/store.sqlite"
} > "$here/runs/pi-second-writer.ndjson" 2>&1

# 3. A read-only open of an idle store, and of a store another process writes.
dir="$root/readonly"
mkdir -p "$dir"
{
  PI_PROBE_FAST=1 probe ask "$dir/store.sqlite" "seed"
  before=$(hash_store "$dir/store.sqlite")
  probe readonly-file "$dir/store.sqlite"
  probe readonly "$dir/store.sqlite"
  echo "{\"step\":\"idle store bytes unchanged by the read-only opens\",\"unchanged\":$([ "$before" = "$(hash_store "$dir/store.sqlite")" ] && echo true || echo false)}"
  probe_bg hold "$dir/store.sqlite"
  writer=$!
  sleep 3
  probe readonly "$dir/store.sqlite"
  echo '{"step":"read-only open beside a live writer done; the writer is still running"}'
  kill -9 "$writer"
  wait "$writer" 2> /dev/null
} > "$here/runs/pi-readonly.ndjson" 2>&1

# 4. VACUUM INTO while idle, then a new turn on the copy; and a copy taken mid-run.
dir="$root/snapshot"
mkdir -p "$dir"
{
  PI_PROBE_FAST=1 probe ask "$dir/store.sqlite" "before the snapshot"
  probe snapshot "$dir/store.sqlite" "$dir/copy.sqlite"
  PI_PROBE_FAST=1 probe ask "$dir/copy.sqlite" "on the copy"
  probe dump "$dir/copy.sqlite"
  probe_bg hold "$dir/store.sqlite"
  writer=$!
  sleep 3
  probe snapshot "$dir/store.sqlite" "$dir/mid-run.sqlite"
  kill -9 "$writer"
  wait "$writer" 2> /dev/null
  echo '{"step":"copy taken while a run held a tool open; reopening the copy"}'
  PI_PROBE_FAST=1 probe reopen "$dir/mid-run.sqlite"
  probe dump "$dir/mid-run.sqlite"
} > "$here/runs/pi-snapshot.ndjson" 2>&1

if pgrep -f "$here/pi-probe.ts" > /dev/null; then
  echo 'a probe process outlived its kill' >&2
fi

for file in "$here"/runs/pi-*.ndjson; do
  echo "$(basename "$file"): $(wc -l < "$file") lines"
done
