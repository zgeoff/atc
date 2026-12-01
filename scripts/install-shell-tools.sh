#!/usr/bin/env bash
# Installs the pinned shfmt and shellcheck into $RUNNER_TEMP/shell-tools and
# adds that folder to $GITHUB_PATH, checking each download against its
# published hash, so what CI checks does not move with the runner image. Each
# download retries on a transient error, and the hash check runs on Linux and
# macOS. The versions and hashes come from SHFMT_VERSION, SHFMT_SHA256,
# SHELLCHECK_VERSION and SHELLCHECK_SHA256.
set -euo pipefail

# check_sha256 <hash> <path> exits non-zero when the file's SHA-256 digest
# differs from <hash>. It compares the digest itself, because `shasum -c`
# also accepts a SHA-1 hash, and reads the file on stdin, because the tools
# prefix their output with a backslash when the path holds one.
check_sha256() {
  local actual
  if command -v sha256sum > /dev/null; then
    actual=$(sha256sum < "$2")
  else
    actual=$(shasum -a 256 < "$2")
  fi
  actual=${actual%% *}
  if [ "$actual" != "$1" ]; then
    echo "install-shell-tools: $2 has sha256 $actual, expected $1" >&2
    exit 1
  fi
}

bin="$RUNNER_TEMP/shell-tools"
mkdir -p "$bin"

curl -fsSL --retry 3 --retry-all-errors -o "$bin/shfmt" \
  "https://github.com/mvdan/sh/releases/download/$SHFMT_VERSION/shfmt_${SHFMT_VERSION}_linux_amd64"
check_sha256 "$SHFMT_SHA256" "$bin/shfmt"
chmod +x "$bin/shfmt"

archive="shellcheck-$SHELLCHECK_VERSION.linux.x86_64.tar.gz"
curl -fsSL --retry 3 --retry-all-errors -o "$RUNNER_TEMP/$archive" \
  "https://github.com/koalaman/shellcheck/releases/download/$SHELLCHECK_VERSION/$archive"
check_sha256 "$SHELLCHECK_SHA256" "$RUNNER_TEMP/$archive"
(cd "$RUNNER_TEMP" && tar -xzf "$archive")
mv "$RUNNER_TEMP/shellcheck-$SHELLCHECK_VERSION/shellcheck" "$bin/shellcheck"

echo "$bin" >> "$GITHUB_PATH"
