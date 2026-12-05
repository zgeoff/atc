#!/usr/bin/env bash
# Packs @atcx/contract and @atcx/client at the version their manifests hold, and lists each tarball
# with its SHA-256, contract first, because the client depends on it. A test-stage job runs it with
# no credential, so no package code shares a runner with the npm identity: the publish job only
# checks each digest and publishes the tarballs with --ignore-scripts.
# Run from anywhere. Usage: pack-npm-tarballs.sh
# Env: TARBALLS, the folder to write the tarballs to, one subfolder per package;
#      GITHUB_OUTPUT, the step's output file (unset: no output).
# Writes packed=<JSON array> to $GITHUB_OUTPUT: an entry per tarball, with folder, name, version,
# file (relative to $TARBALLS) and sha256, in the shape of the shared npm-publish.yml.
set -euo pipefail

root=$(cd "$(dirname "$0")/.." && pwd)
out=${TARBALLS:?TARBALLS is not set}
packed='[]'

for package in contract client; do
  mkdir -p "$out/$package"
  tarball=$(bun "$root/scripts/pack-contract.ts" --out "$out/$package" --package "$package")
  manifest=$(tar -xzOf "$tarball" package/package.json)
  name=$(jq -r .name <<< "$manifest")
  version=$(jq -r .version <<< "$manifest")
  file=$package/$(basename "$tarball")
  sha256=$(sha256sum "$tarball" | cut -d' ' -f1)
  echo "packed $name@$version: $file $sha256"

  packed=$(jq -c --arg folder "packages/$package" --arg name "$name" --arg version "$version" \
    --arg file "$file" --arg sha256 "$sha256" \
    '. + [{folder: $folder, name: $name, version: $version, file: $file, sha256: $sha256}]' \
    <<< "$packed")
done

if [ -n "${GITHUB_OUTPUT:-}" ]; then
  echo "packed=$packed" >> "$GITHUB_OUTPUT"
fi
