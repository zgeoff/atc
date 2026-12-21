# Development

Give each source run its own home, state, and sockets because the installed daemon can speak a
different protocol version. Run the unit checks after you set up the checkout. Before review, run
the additional suites that cover your change.

## Set up the checkout

1. Install the Bun version in `.bun-version` and put `gitleaks`, `shellcheck`, and `shfmt` on your
   `PATH`. Lefthook uses these programs when you commit or push changes.
2. From the repository root, run `bun install`. The install adds the workspace dependencies and sets
   up the Git hooks.
3. Run the checks on a file you changed. A bare `bun run lint` or `bun run typecheck` refuses
   outside CI, so name the files. CI runs the whole-repo type check, lint, and `lint:full`, which
   adds type-aware lint.

   ```bash
   bun run lint <file>...
   bun run test <test-file>...
   ```

Read [AGENTS.md](../../AGENTS.md) for repository rules and the
[architecture overview](../architecture/overview.md) for package responsibilities.

## Run a branch from source

On Linux, run `bun run try` to use your keybindings and sources. Use the isolated shell on macOS or
if you need an empty atc config. If the worktree has a `.env` file, use the isolated shell because
`bun run try` and the daemon it starts can load `.env`.

### Try the branch with your config

1. From the worktree, run `bun run try`. The TUI opens in a temporary home without remote daemon
   entries or workspace root overrides. Your home-relative directory roots and `gh` sign-in still
   work in the source picker.
2. Quit the TUI when you finish. On Linux the wrapper stops leftover processes from the run and
   removes its temporary home.

### Start with an empty config

1. Open an isolated shell from the worktree. Keep it open if you need to sign in to an agent or run
   several atc commands against the same daemon.

   ```bash
   bash scripts/with-test-home.sh bash
   ```

2. Inside that shell, set the unit search path so atc can start its own daemon even when a
   system-wide unit is installed. Start the daemon as a shell job.

   ```bash
   export SYSTEMD_UNIT_PATH="$HOME/.config/systemd/user"
   bun --no-env-file packages/app/src/cli.ts daemon &
   trial_daemon_pid=$!
   ```

3. Once `$XDG_RUNTIME_DIR/atc-daemon.sock` appears, open the TUI. Expect an empty session list.

   ```bash
   bun --no-env-file packages/app/src/cli.ts
   ```

4. Quit the TUI when you finish. Stop the daemon before exiting the isolated shell. The wrapper
   removes the temporary home on exit.

   ```bash
   kill -TERM "$trial_daemon_pid"
   wait "$trial_daemon_pid"
   ```

## Run tests for your change

1. Stage new tests before running a suite through rig so rig can find them. Run
   `bun run test:related <changed_file>` to check the unit tests related to one change. The unit
   scripts run in a temporary home. Run the end-to-end suites with their own runner.
2. If you change code that reads or writes a home directory, run `bun run test:isolation`. The check
   looks for access to canary files outside the test home.
3. If you change an end-to-end flow, run the affected source suite. Pass its file under
   `packages/app/e2e/` to run only that suite. To check all source suites locally, run
   `bun run test:e2e --source-suites`.
4. If you change behavior that a suite checks against a compiled binary, save anything you need from
   `dist/` first. The build replaces that directory. Run `bun run build:binaries`, then export
   `ATC_BIN` with the absolute path of the atc binary for your host. Run `bun run ci:daemon-suites`
   to check the compiled daemon with the same suites that CI runs for your operating system.
5. For Docker or gateway changes, use the Linux x64 setup from the
   [binaries workflow](../../.github/workflows/binaries.yml). Start Docker and prepare the test
   image before running the Docker suites with `ATC_BIN`. Export `ATC_GATEWAY_BIN` with the absolute
   path of the compiled gateway before running the gateway suites. Follow the workflow for the exact
   commands for both checks.

Run `bun run test:toolchain` if your change affects the workspace tooling. To refresh the order of
the unit tests, run `bun run test:timings` to update `bun-test-timings.json`.

## Check an agent integration change

1. If you change the Claude Code mod, run `bun run build:atc-bridge`. Include the regenerated
   embedded copy with the mod change.
2. Run `bun run test:atc-bridge` for the Claude Code mod or `bun run test:codex` for the Codex
   bridge. Use the CLI versions pinned in [the bridge checks](../../scripts/run-bridge-checks.sh).
   Expect the mod to validate and pass its tests, or the Codex bridge to start and resume a thread.
3. Before merging a launch or instrumentation change, sign in to the real agent in the isolated
   shell and start a session from the source build. Check that its name and state appear in the TUI.
   If you changed messaging, send a message and check its outcome. If you changed note reporting,
   send a note and find it in the event stream. Follow the
   [agent integration rules](../../AGENTS.md#agent-integration-contract) for Claude Code's config
   lock and see [Agent integration](../architecture/sessions/agent-integration.md) for
   agent-specific setup.

## Refresh the README demo and hero images

1. If you change the demo, put `vhs`, `ttyd`, `ffmpeg`, and `jq` on your `PATH`. Run
   `bun run demo:record` to record the demo with stand-in agents. The command replaces
   `docs/assets/demo.gif` after the new recording passes a decode check.
2. If you change the hero scene, run `bun run storyboard` and include both generated SVGs with the
   scene change. Run `bun run test:browser` to check the rendered frames for text overlap.

## Check the change before review

1. If you edit docs, run `bun run check:docs`. If you edit a shell file, run `bun run lint:shell` to
   check its syntax and formatting. If you edit a shell script embedded in TypeScript, run
   `bun run check:guest-scripts` to lint the script text.
2. If a hook stops a commit or push, read the hook's output. Fix the reported problem and retry. If
   the PR title check fails, rename the PR to a Conventional Commit and check the new run.
