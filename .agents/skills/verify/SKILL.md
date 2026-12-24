---
name: verify
description:
  'Uses atc the way a user would with `bun verify`: drives the real TUI, daemon, CLI, MCP servers
  and gateway against a stand-in claude in a temp home, and records the verdict that says what you
  checked. Load it before you check a change in the running app, drive a feature, read the deployed
  gateway on prod, or put the verdicts in a PR.'
metadata:
  wringer-template: 'sha256:e167803bf7f2'
  wringer-command: bun verify
---

# Verify atc

Use `bun verify` to start the app, drive what your change touches the way a user would, and record a
verdict of what you checked. Publish the report to the PR, and hand back its link and each feature
you could not check.

## Key rules

- [Check a change](#check-a-change): drive what your change touches, `done`, then publish.
- [What counts as proof](#what-counts-as-proof): the user's path, with trigger and end state.
- [Drive this app](#drive-this-app): this repo's targets, conventions and baseline.

## References

- [Features](references/features.md): to find the feature your change touches, by area.
- [Edit the skill](references/edit-the-skill.md): before you write or fix a map, or edit this skill
  or the registry.
- [When it goes wrong](references/when-it-goes-wrong.md): when a command fails, a feature misbehaves
  or `done` warns, and what to write in a verdict.
- [Exit codes](references/exit-codes.md): what to do for a failed command's `error.code`.
- [The envelope](references/envelope.md): to read a command's output, or print it in one line.

## Check a change

A feature file is a map, with no steps to run in order. Decide what your change needs checked, and
drive that. Run `bun verify --help` for the commands, and `bun verify <command> --help` for a
command's flags, before you guess one. When anything goes wrong, read
[When it goes wrong](references/when-it-goes-wrong.md).

1. In [Features](references/features.md), find each feature your change touches or your task names,
   and read its map.
2. Start the target your task names, or the first launch target in
   [Drive this app](#drive-this-app). `up` starts a launch target's app from your worktree. `attach`
   connects to an app that runs elsewhere, which never holds your edits. Run `bun verify doctor`.
   Expect: `data.passed: true`.
3. Take one feature at a time. Run `bun verify use --feature <feature>`, then drive each path your
   change can affect with the map's "How to drive it", and open each file in `evidence`.
4. Before the next feature, run
   `bun verify done --checked '<what you did, and what you then saw, in 1,000 characters or fewer>'`.
   Expect: `ok: true`, and no `warnings`.
5. Run `bun verify report --human`. Expect: a tick for each feature. Stop the run with `down`, or
   with `detach` for an attached app, so the run's processes free their memory before the push's git
   hook. Push, open the PR, and run `bun verify publish`. Expect: `ok: true`. Publish again after
   each later commit.

## What counts as proof

Keep these rules in every check. A verdict is your claim that you kept them.

- Drive the path a user takes. Use a query command only to read the state of what you drove, before
  and after it.
- Run `use --feature` before you drive a feature, so its commands count towards its verdict.
- Run `doctor` before you drive: a check of a stale app proves nothing.
- Cover each way in, and the success, cancel, error, empty and reload paths the change can affect.
- Check an effect beyond the page, such as a stored row, a log line or a response.
- Show the trigger and the end state together, in `--checked` and its evidence.
- Count a stub or a fake only where the real outside system would stand, never in place of the app's
  own code, storage or path under test.
- When a path can't be reached, name it in `done` with what blocks it, and drive the closest path
  that can.

## Drive this app

These hold for every feature, so keep them here and out of each map. The help marks each command
`[read]` or `[write]`, and a read-only target refuses each `[write]` command but `publish`.

<!-- repo: conventions -->

- Check a change on `local`: run `bun verify use --target local`, then `bun verify up`. `up` starts
  an atc daemon from your worktree in a temp home of its own, with `atc mcp --http`, atc-gateway,
  and a second gateway that holds a wrong token. It records the output of `atc events` as the
  `events` stream, and the daemon's log as the `daemon` stream.
  `bun verify status --get endpoints.home` prints the home's path.
- `docker` runs sessions in Docker containers, and serves only
  [docker-target](references/feature-docker-target.md). It needs a local Docker Engine. Drive it
  after every feature on `local`: run `bun verify down`, then `bun verify use --target docker`, then
  `bun verify up`.
- `prod` is the deployed atc gateway, read-only, and serves only the reads in
  [gateway-routing](references/feature-gateway-routing.md). Drive it only when your task asks you to
  read the deployed gateway, and record no verdict there. Run `bun verify use --target prod`, then
  attach with the gateway's origin and the secret of its read client, `service:wringer-ro`, set on
  the one command, so neither stays in your shell and neither prints:
  `ATC_PROD_ORIGIN="$(op read 'op://atc/atc verify prod mcp client/origin')" ATC_PROD_MCP_SECRET="$(op read 'op://atc/atc verify prod mcp client/credential')" bun verify attach`.
  On prod, a session's name and screen can hold anything, so `prod` keeps its evidence in
  `.wringer/`, and you leave names and screens out of your reply. Run `bun verify detach`, then
  `bun verify use --target local`, when you are done, after a failure too: `detach` removes the copy
  of the secret that the run keeps.
- The only agent on `local` is a stand-in claude. It prints a line that starts `FAKE_CLAUDE_UP` with
  its arguments, then waits on a permission prompt, so the session lists as `blocked`, marked `◆`.
  It prints each line it reads back as `GOT:<line>`, prints each message atc hands it as one JSON
  line, and exits on its own after about 5 minutes. To spawn sessions that start with their turn
  done, marked `✓`, run `bun verify action set-stand-in-start --start turn-done` first, and set it
  back with `--start permission`. When atc runs it with `-p` for a headless turn, the stand-in
  writes `stream-json` and by default ends the turn with the result `GOT:<prompt>`. To pick how a
  turn ends, run `bun verify action set-stand-in-turn --turn <kind>` first, and set it back with
  `--turn result` once the scenario is done.
- Name each session `wv-` and then lowercase letters, digits or hyphens, such as `wv-spawn`, in an
  action and in an MCP spawn alike. Before you drive the next feature, run
  `bun verify action forget-session --name <name>` for each session you spawned: a session you leave
  shows in every later list of the same run.
- Each MCP tool takes a session's id, never its name. Read the id from `structuredContent.id` of the
  spawn, or from `atc_sessions_list`.
- `bun verify mcp call` exits 0 when the tool fails. Read `data.isError`, and the tool's code in
  `data.structuredContent.code`. Pass `--server atc` for `atc mcp` over stdio, or `remote`,
  `gateway` or `gateway-wrong` for the HTTP servers that `up` starts. `bun verify` signs each HTTP
  server in as the run's service client, so add no token. `bun verify mcp tools --server atc` lists
  each tool with its input schema, and `--args '<json>'` passes a call its input.
- `bun verify cli run -- <arguments>` runs the atc CLI of your worktree in the run's home. Put
  `bun verify`'s own flags, such as `--brief` or `--get`, before the `--`: after it, atc reads them.
  Its envelope gives `ok: true` whatever atc exits with, so read `data.exitCode`, `data.stdout` and
  `data.stderr`.
- In the TUI, `terminal press` sends named keys in order, such as `n`, `enter`, `escape` or
  `ctrl+space`. Send a capital letter or a shifted symbol, such as `K` or `?`, with
  `terminal type --text`.
- `terminal start atc` names each terminal `atc-1`, `atc-2` and so on, and a terminal whose TUI quit
  stays listed. Run `terminal stop` before you start another, or pass `--session <name>` to each
  `terminal` command once more than one is listed.
- Read a screen with `terminal screen --get text`: `--brief` cuts the line to 200 characters.
- `db query` reads the daemon's SQLite database. Its `fleet` table holds one row per listed session,
  and its `messages` table one row per message.
- `publish` uploads the evidence of `local` and `docker` to the file host in `CLOUD_FILES_URL`, and
  links it from the public PR. Leave out of a published check each command whose output names the
  machine, such as `atc_spawn_options_get`, which returns the host name. Run `publish` in a subshell
  that reads the token from the 1Password reference in `CLOUD_FILES_TOKEN_REF`, so the token stays
  out of your shell:
  `(CLOUD_FILES_TOKEN="$(op read "$CLOUD_FILES_TOKEN_REF")" && export CLOUD_FILES_TOKEN && bun verify publish)`.
  When either variable is empty, run `bun verify publish --no-upload`, and say so in your reply.

<!-- /repo -->

**Reply:** the PR link that `bun verify publish` returned in `data.pr.url`, and each feature you
could not check, with the command that failed and its `error.code`, or what its map says and what
you saw.
