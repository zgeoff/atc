# Development

atc is a Bun workspace with the app in `packages/app`. Read [AGENTS.md](../../AGENTS.md) for the
layout and the runtime rules. Follow this runbook to set up a checkout, run it, and test it.

## Setting up

1. Install the Bun version in `.bun-version`, gitleaks, which the pre-commit hook runs, and
   shellcheck and shfmt, which the pre-push hook runs.
2. Install the dependencies. The `prepare` script installs the lefthook git hooks:

   ```bash
   bun install
   ```

3. Run the checks:

   ```bash
   bun run typecheck
   bun run lint
   bun run test
   ```

   `bun run lint:full` runs the type-aware lint, and runs in CI only.

lefthook runs oxlint, oxfmt, format-codemod and gitleaks on the staged files before a commit, and
commitlint on the message. Before a push it runs atc's own checks, such as the guest script check
and the import check, and then the
[pre-push baseline](https://github.com/zgeoff/tools/blob/main/docs/architecture/pre-push-baseline.md)
that `@zgeoff/chex` ships, which `lefthook.yml` extends from `node_modules`: the format check, the
type check, the docs checks that the `check:docs` script runs, and the lint and shell lint of the
files the branch changes. atc runs the unit tests for what the branch changes itself, through
`test:related`, in the test home, in place of the baseline's test job. The hook runs one job at a
time, each under a memory cap set to the host's memory, and prints each job's peak memory. A push
that only deletes remote branches, such as `git push origin --delete <branch>`, carries no content,
so the hook skips atc's own checks and the tests. In CI, the shared checks run the shell lint over
every tracked shell script. `bun run lint:shell` runs the same lint by hand, with shfmt's settings
in `.editorconfig`, and leaves out the skill scripts that are synced from another repo. The guest
script check (`bun run check:guest-scripts`) runs shellcheck over the shell scripts that atc holds
as strings, which the shell lint cannot see.

`.github/workflows/pr-title.yml`, a workflow that the tools repo's sync writes, runs commitlint on
the PR title each time a PR opens, changes its title, or takes a push, because a squash merge makes
the PR title the commit subject. When it fails, read its log and rename the PR to match; the rename
runs it again.

## Running from source

A source build must never talk to the daemon your installed release runs, because the two can speak
different protocol versions, and every live client and service unit starts the installed binary.
Give a source build a home of its own, which moves its state directory, config and sockets with it:

```bash
bash scripts/with-test-home.sh bun packages/app/src/cli.ts
```

`with-test-home.sh` points `HOME`, `XDG_RUNTIME_DIR` and the agent homes at a fresh temporary
directory, strips the enclosing atc session's variables so nothing reports to a live daemon, and
removes the directory on exit, after it kills each process still running in it. A run that a kill
stopped leaves its directory and processes behind, and the next run removes them. For a home that
persists across runs, set `HOME` and `XDG_RUNTIME_DIR` to a directory of your own instead. The agent
CLIs read their own config from that home, so sign in to an agent there before you spawn it.

To try a branch with your own keybindings and sources, run `bun run try` from its worktree.
[`run-trial.ts`](../../scripts/run-trial.ts) runs the TUI through `with-test-home.sh`, so the trial
gets the same throwaway home and the same cleanup on exit. It copies your
`~/.config/atc/config.json` into that home with three changes:

- It drops the `daemons` entries, because a remote daemon can speak another protocol version.
- It drops `workspaces.root` and `workspaces.targets`, so a clone lands in the throwaway home.
- It reads a `~` in a directory root as your real home, so the picker lists your own folders.

It keeps your `gh` sign-in, so the GitHub source lists your repositories. Pass `--config <path>` to
use another config, and pass atc's own arguments after `--`, such as `bun run try -- daemon`.

Run from source, atc loads a `.env` file from its working directory, as Bun does by default. A
release binary never reads one, and neither does a `bun run try` trial, so a `.env` can't point the
trial at your installed daemon.

## Tests

`bun run test` runs the suite in parallel inside a throwaway home, so no test touches your real
state. Follow the conventions in the `testing` and `project-testing` skills. No test spawns the real
`claude` binary, except the mod checks below, which start no session.

| Script                                                    | Runs                                                                               |
| --------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| `bun run test:related`                                    | the unit tests beside the files you pass                                           |
| `bun run test:e2e packages/app/e2e/journey-tui-*.test.ts` | the e2e suites you pass, under the e2e lane limit of 15 s                          |
| `bun run test:e2e packages/app/e2e/*-daemon-*.test.ts`    | the daemon suites against a compiled binary, with `ATC_BIN` set                    |
| `bun run test:e2e packages/app/e2e/*-gateway-*.test.ts`   | the gateway suites against a compiled gateway, with `ATC_GATEWAY_BIN`              |
| `bun run test:e2e packages/app/e2e/*-docker-*.test.ts`    | the docker suites against a compiled binary, with `ATC_BIN` set and Docker running |
| `bun run test:atc-bridge`                                 | `claude plugin validate` and `claude plugin test` on the mod                       |
| `bun run test:browser`                                    | the README hero's frame checks, in Chrome, through rig's browser lane              |
| `bun run test:isolation`                                  | the suite in a canary home, failing when a test touches a real home                |
| `bun run test:timings`                                    | the suite, rewriting the timings that start the slowest files first                |

The unit run and the e2e run take their worker count from the
[worker helper](https://github.com/zgeoff/tools/blob/main/docs/architecture/memory-caps.md#the-worker-count):
a small host runs 1 worker, and a `TEST_WORKERS` that you set wins. The Codex and toolchain lanes
always run one file at a time. rig runs only the files git tracks, so `git add` a new test file
before you pass its path to `bun run test`. The pre-push hook runs `bun run test:related` over the
files the branch changes, and leaves `packages/app/e2e/` and the codex lane to you: CI runs the
codex lane, and runs the e2e suites only through the binaries job.

`bun run build:binaries` compiles the release binaries into `dist/`, and `bun run build:atc-bridge`
regenerates the mod's embedded copy after a change to `mods/atc-bridge/`. `bun run demo:record`
records `docs/assets/demo.gif` against two throwaway daemons whose agents are stand-ins, so it
spends no model usage, and needs vhs, ttyd, ffmpeg and jq. Read the comment at the top of
`docs/assets/demo.tape` for how each beat of the recording waits for the last one.

`bun run storyboard` writes the README hero, `docs/assets/hero-dark.svg` and
`docs/assets/hero-light.svg`, from the scene in `scripts/storyboard/hero/`. Commit the two files
with the scene: the unit run fails when they differ from what the build writes, and
`bun run test:browser` checks their frames for overlapping text.

## Checking a change to the agent integration

The tests never start a real agent session, so a change to how atc launches or instruments an agent
gets a manual check against the real CLI before it merges: spawn a session of that agent from a
source build in its own home, and check that its state, name, messages and notes reach the session
list.
