# Agent Guidelines

atc is a terminal control tower for coding-agent sessions (Claude Code, Grok Build and Codex CLI): a
daemon (`atc daemon`) hosts stock agent CLIs in PTYs and runs headless turns. Thin TUI clients drive
them over oRPC peer messages, one JSON message per line. `docs/README.md` indexes the docs, and
`docs/architecture/overview.md` covers how the pieces fit.

## Vision

Aim every design, build and review decision at these goals:

- atc runs your coding agents in a daemon, on as many machines as you like.
- atc runs any agent, on any target.
- Anything a person can do from the TUI, an agent or a script can do too.
- A session keeps running when every client has gone away.

## Required reading

The rules a task needs are not repeated here. Load the skill for the work before starting it. The
shared skills are in your agent's own install. This repo's own skills are in `.agents/skills/`, and
`.claude/skills` links to that folder.

| Skill                | Load before                                                                                            |
| -------------------- | ------------------------------------------------------------------------------------------------------ |
| `code-style`         | writing, reviewing, or renaming any TypeScript — the role table of function verbs and the comment rule |
| `project-code-style` | the same, beside `code-style` — the one folder that departs from it                                    |
| `testing`            | designing, writing, or reviewing tests                                                                 |
| `project-testing`    | the same, beside `testing` — atc's test home and PTY harness                                           |
| `docs-writing`       | writing or editing any committed prose: `docs/`, READMEs, this file, skills                            |
| `ci-design`          | changing a workflow, a job or a step in `.github/workflows/`                                           |
| `project-ci-design`  | the same, beside `ci-design` — atc's CI facts and its own checks workflow                              |
| `tool-contract`      | adding, renaming, or redescribing an `atc mcp` tool or an atc-bridge tool                              |
| `skill-writing`      | writing or editing a skill                                                                             |
| `cold-read`          | checking a skill you wrote or changed, before its PR                                                   |
| `deslop`             | editing the prose of a skill you wrote or changed, before its PR                                       |

When you write or edit a skill:

1. Load the `skill-writing`, `cold-read` and `deslop` skills from your agent's own install. This
   repo keeps no copy of them.
2. Do every step in the "Check it" section of the `skill-writing` skill. In the PR template's Checks
   section, tick the Deslop and Cold read lines, each with the short hash of the commit you checked,
   and leave the chex line for CI.

## Repo structure

atc is one Bun workspace. The root package holds the repo tooling.

```text
packages/
  app/           the atc and atc-gateway entrypoints and the modules they wire together; a module
                 that backs one subcommand lives in its feature folder, src/<feature>/; e2e/ holds
                 the end-to-end suites, which start atc or the gateway as a process
  daemon/        the session fleet, its runtime state, and the protocol server; it loads no plugin,
                 because the app passes in its execution targets and agent adapters
  tui/           the terminal client; it reads and writes no file, because the app passes in its
                 config, listing cache, client log, and daemon boot
  reporters/     the commands that run inside a wrangled session: the hook and statusline
                 reporters, the note, and the message tap; its root entry stays light for start-up
  mcp/           the MCP server: the tools, which stdio and HTTP serve alike, and the HTTP app with
                 its authorization server; the tools reach no module of the authorization server
  gateway/       the gateway's federation: the daemon registry, one connection per daemon, and the
                 routing steps that rewrite ids, pick a daemon, and bind idempotency keys
  fleet-api/     the fleet router that the MCP tools and the gateway's /rpc route both call: the
                 scope checks and the fixed params of each fleet procedure, and the event stream
  client/        @atcx/client, the daemon client npm publishes: connect(), the connection layer
                 that atc's own clients use, connectGateway() for the gateway's /rpc, and AtcError
  contract/      @atcx/contract, the other package npm publishes: the request contract, the public
                 schemas, the error codes, the session env names and the state paths
  plugin-api/    the contracts a plugin implements, among them the AgentAdapter interface
  harnesses/     one package per agent CLI: claude, codex, grok
  execution/     one package per execution provider: local, imp
  sources/       one package per discovery source: dirs, git, github
  config/ core/ lifecycle/ protocol/ store/
                 the shared layers; each package.json describes its own
mods/atc-bridge/ the Claude Code mod
bin/atc          the dev shim that runs the CLI from a checkout
scripts/         the repo tooling and the checks
docs/
  architecture/  what is built
  guides/        steps a user does
  runbooks/      operator and contributor procedures
```

## Packages

- Every workspace package is private and named `@atc/<name>`. Two exceptions: `@atcx/contract` and
  `@atcx/client` are published to npm at atc's version. The contract depends on no other workspace
  package, and the client depends only on the contract. A daemon connection of atc's own opens
  through the client, and `bun run check:daemon-sockets` fails on another opener. The
  `zgeoff/import-zones` rule enforces `.oxlintrc.zones.json`, which sets each package's zone: the
  internal packages it may depend on, the folder rules inside the daemon, and the files that may
  import each confined external package.
- Give a package a second entry point only for a reason, never one per file. The usual reason is
  start-up time: a hook or statusline reporter starts once per event, so it imports a light entry
  that skips the Zod schemas, the protocol contract, and the store.
- Put a test beside the module it tests. Put a flow across several packages beside the module it
  tests in the package that wires those packages together, usually `packages/app/src/`. It runs in
  the unit run, and no repo-root folder holds it.
- Start each file in `packages/app/e2e/` with one of the prefixes that the `testing` skill lists.
  Put `-daemon-`, `-docker-` or `-gateway-` in the name of each suite that checks a compiled binary,
  and in no other name, because CI picks the binary suites by those words. End a daemon suite's name
  in `-linux` or `-macos` when only that OS can run it, and `ci:daemon-suites` runs it only there.
- Keep each test helper in `src/test-utils/` of the package that owns what it fakes or builds. Share
  it through the package's `"./test-utils/*"` export. Another package imports it by package name,
  such as `@atc/core/test-utils/get-record`, with the package as a `workspace:*` dev dependency; a
  file in the owning package imports it by a relative path, which the self-import lint rule
  enforces. The helpers that fake nothing a package owns sit in `@atc/core`, the lowest package.
  Production code never imports a test helper.

## Commands

- Rerun the test files you're working on by naming them: `bun run test <file>...`. The pre-push hook
  runs the related tests of the files you push, so don't run `bun run test:related` by hand first.
  Leave folders, lanes and whole suites to CI, because on a small host they are slow and can time
  out tests your change didn't break.
- Run `bun run lint` and `bun run typecheck` over the whole repo before a push when you want the
  check early.
- Leave `bun run lint:full`, the type-aware pass and the type check, to CI. oxlint runs both through
  `tsrs-lint`, which the `tsrs` package ships and oxlint finds on its own, in tsgolint's place,
  because stock tsgolint runs out of memory under 2 GiB. The script sets `TSRS_FAST=1`, tsrs's fast
  mode. It can run out of memory on a small host.
- `bun run build:atc-bridge` regenerates the mod's embedded copy after a change to
  `mods/atc-bridge/`.
- lefthook fixes the staged files before a commit. Before a push, it runs the chex baseline, several
  `check:*` scripts and the related unit tests. Fix what it reports. To rerun an e2e or lane test
  file you're working on, name it, such as `bun run test:e2e <file>`. CI runs the unit suite and the
  codex lane on a pull request, and every other lane on `main` after the merge.

## Checks

Each check is a root `package.json` script. Run it by script name, never by its command. A failure
prints its own reason, and the rules live where each bullet points.

- `bun run check:imports`: an import cycle inside the app's `src/`, type-only imports included, in
  `scripts/check-imports.ts`.
- `bun run lint`: `.oxlintrc.json`, which takes the package boundaries from `.oxlintrc.zones.json`.
- `bun run lint:mods`: the rules for `mods/`, in `.oxlintrc.mods.json`.
- `bun run check:daemon-sockets`: a file outside a short list that opens a socket, in
  `scripts/check-daemon-sockets.ts`.
- `bun run check:manifests`: each package's manifest, `exports` map, and import specifiers, in
  `scripts/check-manifests.ts`. It also checks each declared workspace dependency against the edges
  in `.oxlintrc.zones.json`, since the lint rule sees only the imports a file holds.
- `bun run check:reach`: what the gateway entry, the reporters, `cli.ts`, and the contract's entries
  may reach, in `scripts/check-reach.ts`.
- `bun run check:contract`: the declarations of the contract and the client against their committed
  snapshots, in `scripts/check-contract.ts`. Pass `--update` after a change to the published types.
- `bun run check:contract-compat`: each procedure's input and answer schemas and the event schema
  against the latest `@zgeoff/atc@*` tag, in `scripts/check-contract-compat.ts`. It fails a change
  that is not additive until `CONTRACT_MAJOR` is higher than that release's, and a new input field
  with no entry in `FEATURE_INPUT_FIELDS` or in `scripts/harmless-input-fields.ts`. A daemon refuses
  every client on another `CONTRACT_MAJOR`, so raise it by one, once per full release, and only for
  a break of the protocol. A break of the clone mirror contract needs a `!` in the title instead.
- `breaking-change.yml`: fails a pull request that removes or changes a line of
  `packages/contract/declarations.snap` or `packages/client/declarations.snap` unless its title has
  a `!` before the colon. A pull request that only adds lines passes without one. Run
  `bun run check:contract --update` and mark the title when you break the published types.
- `bun run check:bundle`: the execution providers the atc bundle carries, in
  `scripts/check-bundle.ts`.
- `bun run check:disable-baseline`: the count of directives that switch off an import rule, against
  `scripts/disable-baseline.json`.
- `bun run check:raw-escapes`: a raw ESC byte in source, which the TUI writes as a `\u001B` escape.
- `bun run check:guest-scripts`: shellcheck over the shell scripts that atc runs with `sh -c`,
  mostly in a guest, and an exported `*_SCRIPT` constant missing from a package's `guest-scripts`
  entry, in `scripts/check-guest-scripts.ts`.
- `bun run check:source-entries`: a test helper that hard-codes a source entry that
  `scripts/with-test-home.sh` exports.
- `bun run deadcode`: knip, configured in `knip.json`.
- `bun run test:isolation`: the suite in a canary home, failing when a test touches a real home.

## Dependencies

- `bunfig.toml` holds new versions back for 7 days. When the latest version is younger, pin the
  newest version that passes. One exception: a low-risk release younger than the gate may get a
  `minimumReleaseAgeExcludes` entry with a dated removal comment, in the form
  `# <package> <version> (published <date>) ages past the gate ~<date> — remove then`. The entry and
  its comment come out on that date.
- A dependency knip cannot see gets its `knip.json` ignore in the PR that adds it, with the reason
  in the PR description. `knip.json` takes no comments, so the reasons for its ignores live here:
  - `@stylistic/eslint-plugin`: `@zgeoff/oxlint-config`, which `.oxlintrc.json` extends, loads it by
    name as a JS plugin.
  - The `openssl` binary: the test certificate helper runs it to make a self-signed certificate, and
    no package provides it.
  - `rig.config.ts` as an entry: rig loads it by name, and it holds the one import of `@zgeoff/rig`
    that knip can see.

## Runtime rules

- The TUI is hand-rolled ANSI on purpose, with no TUI framework. `bun run lint` refuses an import of
  one through the `hand-rolled-tui` rule in `.oxlintrc.zones.json`.
- Releases ship only compiled binaries (`bun build --compile`). Code that needs a file outside the
  bundle at runtime, such as a package's native binary or the source tree, checks
  `isCompiledBinary()` and takes the path that works without `node_modules`. CI runs the daemon
  suite through each binary with `ATC_BIN`, so that branch is tested.
- The live install on a machine runs an installed release. The global MCP server entry, every
  service unit, and every long-running `atc` process start the installed binary, never
  `bun packages/app/src/cli.ts` from a checkout, so a pull or branch switch never changes the
  protocol a live client speaks. Run a source build against a daemon and a state directory of its
  own.

## Agent integration contract

See [Agent integration](docs/architecture/sessions/agent-integration.md) for how each agent is
instrumented. These rules hold for any change to it:

- Everything specific to one agent CLI lives in its adapter behind the `AgentAdapter` interface. A
  new agent CLI is an adapter, not a refactor.
- Claude sessions are instrumented only through files atc writes and passes per invocation: the
  generated `--settings` file, the `atc-bridge` mod passed as `--plugin-dir`, and the per-session
  folders the doc lists. The folder-trust entries below are the only other change atc makes for a
  Claude session.
- Never write into the user's own agent config. Instrumentation an agent cannot take per invocation
  is a documented self-install step (`atc grok-hooks`, `atc codex-hooks`). Two exceptions, both
  under Claude's own lock, since Claude takes trust no other way:
  - a local launch that opts into clone trust adds one folder-trust entry for its verified clone
    root to the user's Claude config;
  - each local Claude launch adds a folder-trust entry for the session's own scratch folder, because
    Claude 2.1.328 asks for trust on each `--add-dir` folder.
- The config's `agents` map is the registry: one adapter per entry, keyed by the entry's id. A
  Claude-compatible backend is an entry with a `baseURL`, not a new adapter factory per vendor. A
  helper command supplies its credential, which never goes in the generated file.
- Hook and statusline reporters run inside the wrangled session and always exit 0, so a broken
  reporter never breaks the session it reports on.
- The agent is the naming authority for sessions: a `/rename` custom title beats a user-typed name,
  which beats an auto-summary.
- Before you merge a change to this contract, check it by hand against real Claude Code. The check
  also confirms that the pinned Claude Code version refreshes a held config lock well inside the age
  at which atc takes a lock over as stale, because the lock's test runs against `proper-lockfile`
  and not against Claude.

## State

State lives in `~/.local/state/atc/`. See the [architecture overview](docs/architecture/overview.md)
for its stores.

- `status.json` stays a plain file, because a script can read it without speaking the protocol.
- When a session crashes, rewrite nothing in the fleet, so the next restore tries it again. A
  session that crashes right after a restore is saved as crashed and stays down. See
  [Session recovery](docs/architecture/sessions/recovery.md#the-saved-fleet) for the rules for each
  rewrite.

## Banned words

`chex prose`, which `bun run check:docs` runs, greps for most of these, and skips this file because
it holds the list.

- `anchor` and `anchors on`, in the data-modelling sense. A link anchor such as `#section-heading`
  is a different word and stays.
- `bites`, `CAS`, `ceiling`, `fence` and `fencing`, `floor`, `load-bearing`, `seam`, `surface`.
