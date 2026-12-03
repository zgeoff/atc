#!/usr/bin/env bash
# Runs the command before `--` on the arguments after it, adding the binary
# smoke suites for this OS when no e2e test file follows (smoke/pick-platform-suites.ts
# holds the OS rule, and a suite for another OS passed by hand is refused), only the
# daemon suites for this OS with --daemon-suites, which the binaries workflow runs, or
# every other e2e suite with --source-suites, which CI runs from source. It takes only
# e2e test files and the `bun test` options listed below, and refuses anything else, so
# `bun run test:e2e` never runs a test outside packages/app/e2e/ under the e2e lane
# limit. It refuses a run that finds no file, which bun test would widen to every test.
set -euo pipefail
# A glob that matches no file expands to nothing, never to its own text as a path.
shopt -s nullglob

command=()

while [ "$#" -gt 0 ] && [ "$1" != "--" ]; do
  command+=("$1")
  shift
done

[ "$#" -gt 0 ] && shift

refuse() {
  echo "with-e2e-paths: $1 is not an e2e test file or a supported option; pass e2e test files, --source-suites or --daemon-suites and -t, --bail, --rerun-each, --only, --todo, --randomize, --seed, --parallel, --no-isolate, --reporter, or --reporter-outfile" >&2
  exit 2
}

root="$(pwd -P)/packages/app/e2e/"
suite_rule="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)/smoke/print-suite-rule.ts"
options=()
files=()
source_suites=false
daemon_suites=false

while [ "$#" -gt 0 ]; do
  case "$1" in
    -t | --test-name-pattern | --rerun-each | --reporter | --reporter-outfile | --seed | --parallel)
      [ "$#" -ge 2 ] || refuse "$1"
      options+=("$1" "$2")
      shift 2
      ;;
    --test-name-pattern=* | --rerun-each=* | --reporter=* | --reporter-outfile=* | --seed=* | --parallel=* | --bail | --bail=* | --only | --todo | --randomize | --no-isolate)
      options+=("$1")
      shift
      ;;
    --source-suites)
      source_suites=true
      shift
      ;;
    --daemon-suites)
      daemon_suites=true
      shift
      ;;
    -*)
      refuse "$1"
      ;;
    *)
      if [[ "$1" != *.test.ts || ! -f "$1" ||
        "$(cd "$(dirname "$1")" && pwd -P)/" != "$root"* ]]; then
        refuse "$1"
      fi
      needed="$(bun "$suite_rule" needs "$1")"
      if [ -n "$needed" ]; then
        echo "with-e2e-paths: $1 runs only on $needed" >&2
        exit 2
      fi
      files+=("$1")
      shift
      ;;
  esac
done

empty_message="no suite runs on this OS"

refuse_beside() {
  echo "with-e2e-paths: $1 picks its own suites; pass it with no e2e file and no other suite mode" >&2
  exit 2
}

if [ "$source_suites" = true ] && [ "$daemon_suites" = true ]; then
  refuse_beside "--daemon-suites"
elif [ "$source_suites" = true ]; then
  [ "${#files[@]}" -eq 0 ] || refuse_beside "--source-suites"
  empty_message="no source suite found"
  for suite in packages/app/e2e/*.test.ts; do
    case "$suite" in
      packages/app/e2e/*-daemon-* | packages/app/e2e/*-docker-* | packages/app/e2e/*-gateway-*) ;;
      *) files+=("$suite") ;;
    esac
  done
elif [ "$daemon_suites" = true ]; then
  [ "${#files[@]}" -eq 0 ] || refuse_beside "--daemon-suites"
  empty_message="no daemon suite runs on this OS"
  while IFS= read -r suite; do
    files+=("$suite")
  done < <(bun "$suite_rule" pick packages/app/e2e/*-daemon-*.test.ts)
  [ "${#files[@]}" -eq 0 ] || echo "with-e2e-paths: running the daemon suites ${files[*]}" >&2
elif [ "${#files[@]}" -eq 0 ]; then
  while IFS= read -r suite; do
    files+=("$suite")
  done < <(bun "$suite_rule" pick packages/app/e2e/*-daemon-*.test.ts packages/app/e2e/*-gateway-*.test.ts)
  [ "${#files[@]}" -eq 0 ] || echo "with-e2e-paths: no file given, running ${files[*]}" >&2
fi

# A run with no file would make bun test run every test it finds, binary suites included.
if [ "${#files[@]}" -eq 0 ]; then
  echo "with-e2e-paths: $empty_message" >&2
  exit 2
fi

exec "${command[@]}" ${options[@]+"${options[@]}"} "${files[@]}"
