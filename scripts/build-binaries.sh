#!/usr/bin/env bash
# Compiles one static atc binary per supported platform into dist/, plus the
# atc-gateway binary for linux-x64, and writes their checksums. Every target
# cross-compiles from any host, so one runner builds the whole set. A target
# list on the command line narrows the set; the gateway builds when it
# includes linux-x64.
set -euo pipefail

cd "$(dirname "$0")/.."

targets=("$@")

if [ ${#targets[@]} -eq 0 ]; then
  targets=(darwin-arm64 darwin-x64 linux-x64 linux-arm64)
fi

rm -rf dist
mkdir -p dist

# A compiled binary otherwise loads a .env file from whatever directory it
# starts in, so a stray ~/.env would reach the daemon's environment and every
# process it starts. Bytecode moves parsing the bundle from each start to the
# build: a hook or statusline command starts once per event inside a session,
# often beside the agent's own startup on a small guest, and a parse of the
# whole bundle there can outlast the agent's hook time limit. Bytecode takes
# the ESM format, which the entry's top-level await needs anyway.
compile=(bun build --compile --bytecode --format=esm --no-compile-autoload-dotenv)

for target in "${targets[@]}"; do
  "${compile[@]}" --target="bun-$target" packages/app/src/cli.ts --outfile "dist/atc-$target"

  if [ "$target" = linux-x64 ]; then
    "${compile[@]}" --target=bun-linux-x64 packages/app/src/gateway.ts --outfile dist/atc-gateway-linux-x64
  fi
done

(cd dist && shasum -a 256 atc-* > SHA256SUMS)

# The release checks the checksum file against this digest before it attaches
# the binaries, so the bytes it ships are the bytes this run built and tested.
if [ -n "${GITHUB_OUTPUT:-}" ]; then
  echo "sha256sums=$(shasum -a 256 dist/SHA256SUMS | cut -d' ' -f1)" >> "$GITHUB_OUTPUT"
fi
