#!/bin/sh
# Install the atc CLI for this machine from a GitHub release into
# ~/.local/bin (or ATC_INSTALL_DIR). No Bun or Node is needed.
#
#   curl -fsSL https://raw.githubusercontent.com/zgeoff/atc/main/install.sh | sh
#
# Env: ATC_INSTALL_VERSION  a release such as 9.3.0 (default: the latest)
#      ATC_INSTALL_DIR      where the binary goes (default: ~/.local/bin)
#      ATC_RELEASES_URL     the releases page (default: zgeoff/atc's on GitHub)
#
# The binary is checked against the release's SHA256SUMS, and with the gh CLI
# on PATH and logged in, against the release's build provenance too. Nothing
# is installed when a check fails.
set -eu

releases=${ATC_RELEASES_URL:-https://github.com/zgeoff/atc/releases}
dir=${ATC_INSTALL_DIR:-$HOME/.local/bin}

fail() {
  echo "atc: $*" >&2
  exit 1
}

case "$(uname -s)" in
  Darwin) os=darwin ;;
  Linux) os=linux ;;
  *) fail "no binary for $(uname -s)" ;;
esac

case "$(uname -m)" in
  arm64 | aarch64) arch=arm64 ;;
  x86_64 | amd64) arch=x64 ;;
  *) fail "no binary for $(uname -m)" ;;
esac

# The tag is resolved once, so the binary and SHA256SUMS come from the same
# release even when a new one is published in between.
if [ -n "${ATC_INSTALL_VERSION:-}" ]; then
  tag=@zgeoff/atc@${ATC_INSTALL_VERSION#v}
else
  latest=$(curl -fsSLI -o /dev/null -w '%{url_effective}' "$releases/latest") ||
    fail "cannot reach $releases/latest"
  tag=${latest#*/releases/tag/}
  tag=$(printf '%s' "$tag" | sed -e 's/%40/@/g' -e 's/%2[Ff]/\//g')
fi

case "$tag" in
  @zgeoff/atc@[0-9]*.[0-9]*.[0-9]*) ;;
  *) fail "no release found at $releases (got '$tag')" ;;
esac

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

curl -fsSL "$releases/download/$tag/SHA256SUMS" -o "$tmp/SHA256SUMS" ||
  fail "release $tag has no SHA256SUMS yet; install a named version with ATC_INSTALL_VERSION, or try again after the next release"

name=atc
repo=zgeoff/atc
asset=$name-$os-$arch
want=$(awk -v name="$asset" '$2 == name { print $1 }' "$tmp/SHA256SUMS")
[ -n "$want" ] || fail "SHA256SUMS for $tag lists no $asset"

echo "atc: downloading $asset $tag"
curl -fsSL "$releases/download/$tag/$asset" -o "$tmp/$asset" || fail "cannot download $asset $tag"

if command -v sha256sum > /dev/null 2>&1; then
  got=$(sha256sum "$tmp/$asset" | cut -d' ' -f1)
else
  got=$(shasum -a 256 "$tmp/$asset" | cut -d' ' -f1)
fi
[ "$got" = "$want" ] || fail "$asset does not match SHA256SUMS for $tag; nothing installed"

# gh asks the GitHub API for the attestation, which needs a login
if command -v gh > /dev/null 2>&1 && gh auth status --active --hostname github.com > /dev/null 2>&1; then
  gh attestation verify "$tmp/$asset" -R "$repo" --signer-workflow zgeoff/tools/.github/workflows/release-assets.yml > /dev/null ||
    fail "could not verify provenance of $asset from $repo; nothing installed"
  echo "atc: provenance verified"
elif command -v gh > /dev/null 2>&1; then
  echo "atc: gh is not logged in; skipped the provenance check"
fi

# copied next to the target first, so the rename replaces an old binary in
# one step even when the temp directory is on another filesystem
mkdir -p "$dir"
cp "$tmp/$asset" "$dir/.$name.tmp"
chmod +x "$dir/.$name.tmp"
mv "$dir/.$name.tmp" "$dir/$name"

# on its own line, so set -e stops here when the binary does not run
version=$("$dir/$name" --version)
echo "atc: installed $version to $dir/$name"

case ":$PATH:" in
  *":$dir:"*) ;;
  *) echo "atc: add $dir to your PATH" ;;
esac
