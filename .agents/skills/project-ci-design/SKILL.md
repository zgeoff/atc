---
name: project-ci-design
description:
  "atc's test budget and required checks, where each of its CI scripts and slow tests lives, and
  when to run a slow test on your branch before you merge. Load it beside ci-design before you add
  or change a workflow, a job or a step in atc."
metadata:
  kind: rule-set
---

# atc CI design

## Facts

| Fact            | Where                                                                            |
| --------------- | -------------------------------------------------------------------------------- |
| Test budget     | 3 min                                                                            |
| Required checks | `gh api repos/zgeoff/atc/rules/branches/main`, the `required_status_checks` rule |

## Where CI work goes

atc follows the `ci-design` skill: `pr.yml` is the shared small-repo file, and `main.yml` holds the
slow tests and the release jobs.

- Add a check as a package script, and list it under `scripts` in
  [`.github/ci.yml`](../../../.github/ci.yml). The shared `checks.yml` runs the list in order and
  stops at the first failure. The list holds the static checks, `ci:test` (the unit suite, once, in
  the home that [`with-test-home.sh`](../../../scripts/with-test-home.sh) gives it, with its temp
  files on tmpfs under the 8 GB memory cap; `test:isolation` fails the run when the suite reads or
  changes a file in its canary home) and `ci:bridges` (the Claude Code mod and the Codex bridge,
  against the pinned builds of both CLIs, which `scripts/run-bridge-checks.sh` installs).
- Leave the shared checks out of the list: the docs checks, the audit, the shell lint and the secret
  scan run in `checks.yml` itself.
- Add a job that builds or runs on macOS or on arm64 to
  [`binaries.yml`](../../../.github/workflows/binaries.yml), which the `binaries` job of `main.yml`
  calls. It builds the 4 binaries and the npm tarballs, stores both under the commit's SHA, and
  smoke-tests each binary on its platform. Its `slow-tests` entry is `always`, because it builds
  what ships.
- Keep each release job in `main.yml` push-only, and make `release` need every test job.
  `bun x chex workflows` fails a release job without the push condition, and a `release` job that
  lacks a test job in its needs.

## Running a slow test on a branch

Before you merge a change to one of the paths below, run its job on the branch, because no pull
request run starts it. A failure on `main` blocks every release until someone fixes it.

```bash
gh workflow run main.yml --ref <branch> -f tests=<job>
```

- Run `binaries` for `packages/daemon/`, `packages/lifecycle/`, the start-up files in
  `packages/app/src/`, `scripts/build-binaries.sh`, `scripts/smoke/` and
  `.github/workflows/binaries.yml`.
- Run `test-e2e` for `packages/tui/` and `packages/app/e2e/`.
- Run `test-toolchain` for `packages/contract/`, `packages/client/`, and a script that a
  `*.toolchain.test.ts` file in `scripts/` runs.
- Run `test-browser` for `scripts/storyboard/`.

Read the run's conclusion, and put the run's link in the pull request. The run never counts as a
passed commit, and its release jobs never run.

## The required checks

Require `pr / checks`, and no job of `main.yml`. A step you add to `.github/ci.yml` needs no
required check of its own.
