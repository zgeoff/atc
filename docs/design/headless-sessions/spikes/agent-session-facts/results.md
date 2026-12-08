# Spike results: agent session facts

Three designs rest on facts about packages that no one had checked:

- atc's
  [headless sessions](https://github.com/zgeoff/atc/blob/8d0566f3d012d8411f0541e6d403468958008b1d/docs/design/headless-sessions.md)
  design, on the Claude Agent SDK's result message and on impz's GitHub App grants;
- atc's
  [durable agent kind](https://github.com/zgeoff/atc/blob/8d0566f3d012d8411f0541e6d403468958008b1d/docs/design/durable-agent-kind.md)
  design, on pi-durable's storage and pi-ai's credential lookup;
- boxxy's
  [plug-ins](https://github.com/zgeoff/boxxy/blob/338b1096c1a43994362238b3fe205969a29abac4/docs/design/boxxy/plugins.md#worker-agent-sdk)
  design, on how its agent worker calls the SDK.

Read it before you build a part of one of those designs, to learn which of its facts hold and what
to change first. Each assumption gets what the design says, what the evidence shows, a verdict, and
the change each design should make. A verdict is that the assumption holds, holds with a change, or
breaks. An assumption with two parts that differ gets a verdict for each part.

## Setup

| Thing checked           | Version                                                            |
| ----------------------- | ------------------------------------------------------------------ |
| Claude Agent SDK        | `@anthropic-ai/claude-agent-sdk` 0.3.316, as atc's catalog pins it |
| Claude Code, in the SDK | 2.1.316, from the SDK's `claude-agent-sdk-linux-x64` package       |
| pi-durable and pi-ai    | `@earendil-works/pi-durable` 1.8.0 and `pi-ai` 1.8.0, the latest   |
| impz                    | commit `5a70e5c7d`, which adds the `github-app` secret kind        |
| Bun, gh                 | Bun 1.4.3, GitHub CLI 2.99.0                                       |

Every probe ran without a credential, and none reached a model provider:

- [`sdk-probe.ts`](./sdk-probe.ts) serves a fake of the Messages API on loopback and points the
  SDK's Claude Code binary at it through `ANTHROPIC_BASE_URL`, with a dummy key, a scratch `HOME`
  and `CLAUDE_CONFIG_DIR`, and `settingSources: []`. Each fake reply reports 1,000 input and 50
  output tokens. [`run-sdk-probes.sh`](./run-sdk-probes.sh) runs each scenario under `unshare -rn`
  with only loopback up, so the binary can reach nothing else.
- [`pi-probe.ts`](./pi-probe.ts) runs pi-durable under Bun on SQLite storage with pi-ai's faux
  provider. [`run-pi-probes.sh`](./run-pi-probes.sh) kills writers with SIGKILL mid-tool and reopens
  them. pi-durable was installed with `npm install --ignore-scripts` into its own folder under
  `/tmp`.
- [`pi-auth-probe.ts`](./pi-auth-probe.ts) replaces `fetch` with a stub that records the headers
  pi-ai sends and answers 401.
- [`filter-probe.ts`](./filter-probe.ts) runs impz's own `isRequestInFilter`, copied from
  `5a70e5c7d`, over the requests git and `gh` send. `gh` ran with `GH_DEBUG=api` under
  `unshare -rn`, which prints each request before it fails to connect.

```bash
./run-sdk-probes.sh <claude-agent-sdk-package-dir>
./run-pi-probes.sh <node_modules-with-pi-durable-1.8.0>
unshare -rn env -i PATH=/usr/bin:/bin HOME=/tmp/pi-auth ANTHROPIC_OAUTH_TOKEN=imp-broker-placeholder \
  "$(command -v bun)" pi-auth-probe.ts <node_modules> impz-placeholder
GH_DEBUG=api GH_TOKEN=dummy unshare -rn gh pr view 1 -R acme/widgets
git -C <impz> show 5a70e5c7d:packages/daemon/src/network/broker/tls/is-request-in-filter.ts > /tmp/filter.ts
bun filter-probe.ts /tmp/filter.ts
```

Each run's output is in [`runs/`](./runs/), one NDJSON file per scenario. A file and line below such
as `sdk.d.ts:6120` is in the installed SDK package.

## Claude Agent SDK

### The result message's fields

**Assumed** (headless sessions): the result carries `usage`, `modelUsage`, `total_cost_usd`,
`num_turns`, `duration_ms`, and `structured_output` when `outputFormat` is set.

**Evidence:** `SDKResultSuccess` (`sdk.d.ts:6025`) and `SDKResultError` (`sdk.d.ts:5957`) both carry
`duration_ms`, `num_turns`, `total_cost_usd`, `usage`, `modelUsage`, `is_error`,
`permission_denials`, `terminal_reason` and `session_id`. `structured_output?: unknown` is on the
success variant only (`sdk.d.ts:6120`), and `errors: string[]` on the error variant only
(`sdk.d.ts:5986`). `ModelUsage` (`sdk.d.ts:1484`) holds `inputTokens`, `outputTokens`,
`cacheReadInputTokens`, `cacheCreationInputTokens`, `costUSD` and more, per model. Every run in
`runs/sdk-*.ndjson` that ended with a result shows these fields filled.

**Verdict:** holds with a change. The types and docs require two changes:

- `usage` counts only the main loop, and leaves out subagents (`sdk.d.ts:5971`). Take token counts
  from `modelUsage` summed over its models, not from `usage`.
- A `success` result can carry `is_error: true`, for example when the last request ended on an API
  error or a refusal
  ([structured outputs](https://code.claude.com/docs/en/agent-sdk/structured-outputs#error-handling)).
  Map it to `agent_error`.

### Usage of a resumed query

**Assumed:** atc's turn usage is that turn's own, because one turn is one attempt. boxxy assumes a
resumed session's figures cover that query alone, and reports `unavailable` when they don't.

**Evidence:** the doc comment on `total_cost_usd` and `modelUsage` (`sdk.d.ts:5967`, `:5975`) says a
resumed session continues from the totals its transcript saved, "so the first result already carries
the earlier turns". The
[cost tracking](https://code.claude.com/docs/en/agent-sdk/cost-tracking#accumulate-costs-across-multiple-calls)
page says the same from Claude Code 2.1.277. In `runs/sdk-resume.ndjson`, the second query made one
model request of 1,000 input tokens, and its result reports `modelUsage` of 2,000 input tokens and
`total_cost_usd` of 0.0075, twice the first query's 0.00375. Its `usage` reports 1,000, because
`usage` is per query. In `runs/sdk-abort-resume.ndjson`, a query aborted after one model request
yields no result. The resumed query's result then counts the aborted query's request as well.

**Verdict:** breaks, for both designs. A turn's own usage is its result's `modelUsage` and
`total_cost_usd` minus those of the session's previous result, per model.

**Change:**

- atc: the daemon keeps each headless session's last cumulative `modelUsage` and cost, and computes
  each turn's `TurnUsage` as the difference. The turn after a `stopped` turn also carries the
  stopped turn's spend, because the stopped turn reported none.
- boxxy: `read` subtracts the totals recorded for the attempt it continues, kept in `recorded`, in
  place of reporting `unavailable`. The same note on stopped attempts applies.

### Structured output, and the error when retries run out

**Assumed:** `outputFormat: { type: 'json_schema', schema }` puts the value in `structured_output`,
the SDK re-prompts on a value that misses the schema, and `error_max_structured_output_retries` ends
the attempt.

**Evidence:**

- `runs/sdk-structured-ok.ndjson`: Claude Code adds a `StructuredOutput` tool whose `input_schema`
  is the schema as given. The fake's first reply called it, the query made no second request, and
  the result had `structured_output: {"fixed":true}` with `subtype: "success"`.
- `runs/sdk-structured-bad.ndjson`: the fake answered 5 times with a value that missed the schema.
  Each got an error tool result naming the mismatch. The result then had
  `subtype: "error_max_structured_output_retries"`, `is_error: true`,
  `terminal_reason: "structured_output_retry_exhausted"`, no `structured_output`, and an `errors`
  entry that names the 5 attempts. Its `total_cost_usd` covers all 5 requests.
- `runs/sdk-schema-2020.ndjson`: a schema with `$schema` set to draft 2020-12 made the CLI exit with
  code 1 before any model request. The stream threw, and it yielded no result. The
  [structured outputs](https://code.claude.com/docs/en/agent-sdk/structured-outputs#type-safe-schemas-with-zod-and-pydantic)
  page says the SDK validates with draft-07, and that zod emits 2020-12 unless told
  `target: "draft-7"`.
- `runs/sdk-schema-union.ndjson`: a top-level `anyOf` with no `type: "object"` went to the fake
  unchanged as the tool's `input_schema`, and the fake accepted it.

**Verdict:** holds, with changes:

- atc: refuse an `outputSchema` that declares a `$schema` other than draft-07 with `invalid_params`
  at spawn, since otherwise the turn ends `no_result` with only the CLI's stderr. Require
  `type: "object"` at the top, for the reason below.
- boxxy: build the outcome schema with `z.toJSONSchema(schema, { target: "draft-7" })`. Wrap the
  outcome union in one object property, such as
  `{ type: "object", properties: { result: <union> } }`, because the Messages API needs a tool's
  `input_schema` to be an object. A live model is needed to confirm the API refuses a top-level
  union.

### `tools` and `allowedTools`

**Assumed** (boxxy): `tools` is the agent's whole inventory, and `allowedTools` lists the tools
approved without a prompt.

**Evidence:** `Options.tools` (`sdk.d.ts:1701`) "specif[ies] the base set of available built-in
tools", and `allowedTools` (`sdk.d.ts:1644`) lists tools "auto-allowed without prompting", adding
"to restrict which tools are available, use the `tools` option instead". In `runs/sdk-perms.ndjson`,
with `tools: ['Read', 'Bash']`, the init message and every request to the fake listed only `Bash`
and `Read`. A call to `Write` got the error result "No such tool available: Write". With no `tools`
option (`runs/sdk-plain.ndjson`), the request offered 12 tools, among them `Agent`, `Workflow`,
`Skill` and `ScheduleWakeup`.

**Verdict:** holds. Always pass `tools`: the default inventory is wide.

### What `permissionMode: 'dontAsk'` lets through

**Assumed** (boxxy): `dontAsk` refuses every call that would prompt, while calls that need no
approval, such as file reads and read-only shell commands, still run.

**Evidence:** the
[permissions](https://code.claude.com/docs/en/agent-sdk/permissions#dont-ask-mode-dontask) page says
`dontAsk` turns each prompt into a denial without calling `canUseTool`. It runs calls an allow rule,
a hook or `allowedTools` approves, and calls that need no approval in `default` mode, such as file
reads inside the working directories, read-only Bash commands and `Agent`. It denies
`AskUserQuestion`, network-path reads and critical-path removals even when allowed. In
`runs/sdk-perms.ndjson`, with `allowedTools: ['Read']`, Bash `ls` ran, Bash `touch made-by-agent`
was denied, and no file was made. The result listed the `touch` call in `permission_denials` and
still ended `success`.

**Verdict:** holds as boxxy states it. A denied call shows only in `permission_denials`, so a worker
that wants to record denials reads that field.

### `resume` and `abortController`

**Assumed** (boxxy): an aborted query leaves its session resumable. The SDK docs leave this open.

**Evidence:**

- `Options.abortController` (`sdk.d.ts:1586`) only says the query "will stop and clean up
  resources". The SDK's process transport in `sdk.mjs` ends the child's stdin on abort, sends
  SIGTERM 2 seconds later, and SIGKILL 5 seconds after that.
- In `runs/sdk-abort-resume.ndjson`, the abort came while the fake held the second model request
  open. The stream yielded no result and threw `Claude Code process aborted by user`. The transcript
  kept the prompt, the tool call and its result.
- A `resume` with the same session ID then ran. Claude Code added an assistant entry reading "No
  response requested." for the cut-off request, the next request carried the whole history, and the
  result's totals included the aborted request.
- `resume` loads the transcript from `$CLAUDE_CONFIG_DIR/projects/<encoded cwd>/<session>.jsonl` on
  the same machine
  ([sessions](https://code.claude.com/docs/en/agent-sdk/sessions#resume-across-hosts)). A
  `sessionStore` adapter can mirror it elsewhere.

**Verdict:** holds against the fake, for an abort during a model request. An abort during a tool
call that writes is untested.

**Change:**

- atc: a `stopped` turn has no usage of its own, and the next turn's difference carries it.
- boxxy: the accepted risk that "a session resumes only on the host that ran it" has an answer in
  the SDK's `sessionStore` option, if the owner wants one.

### More than one result per stream

**Assumed** (headless sessions): a turn ends once, and a later event changes nothing.

**Evidence:** `SDKResultMessage`'s doc comment (`sdk.d.ts:6021`) says the CLI emits one result per
turn, and that in single-prompt mode the process exits after it. System messages may still follow
it. The
[cost tracking](https://code.claude.com/docs/en/agent-sdk/cost-tracking#understand-token-usage) page
says only streaming-input mode yields several results from one `query()`. Every run here was
single-prompt, and each yielded at most one result. After an error result, the loop over `query()`
then throws (`runs/sdk-structured-bad.ndjson`), as the
[agent loop](https://code.claude.com/docs/en/agent-sdk/agent-loop#handle-the-result) page says.

**Verdict:** holds. One `query()` per turn yields one result. The runner must take the first result
as the turn's end, and ignore the throw that follows an error result. atc's `startClaudeHeadlessRun`
today calls `onFailed` for the error result and again from its `catch`.

### The SDK's `env`

**Assumed** (boxxy): `env` replaces the child's environment, so the agent's process gets the agent
entry's environment and nothing else.

**Evidence:** `Options.env` (`sdk.d.ts:1721`) says the value replaces the child's environment
entirely. `runs/sdk-env-bare.ndjson` ran with only the base URL and the dummy key in `env`, no
`HOME` and no `PATH`. The query succeeded. The transcript landed in neither the scratch folder nor
the user's `~/.claude`. The probe ran as uid 0 inside the namespace, so the CLI fell back to that
user's home, and the run doesn't show where a real process would write.

**Verdict:** holds. Give each agent entry's `env` `HOME`, `CLAUDE_CONFIG_DIR` and `PATH`, so that
`resume` finds its transcript and the Bash tool finds its programs.

## pi-durable

### One writer per store

**Assumed** (durable agent kind): pi-durable opens SQLite storage with one writer.

**Evidence:** the README's Storage section says "One process writes a storage at a time; there is no
cross-process locking." The SQLite storage reads `next_id` once at open and mints IDs from memory
(`dist/storage/sqlite/storage.js`), and the Session keeps its state in memory. In
`runs/pi-second-writer.ndjson`, a second process opened the store while the first was still running
a tool. The second process treated that tool as cut off by a crash. It committed an `interrupted`
tool result and ran the next model request, while the first process still ran the tool.

**Verdict:** breaks as assumed. pi-durable leaves single writing to the host, and a second writer
corrupts the run's meaning without any error.

**Change:** the runner takes an exclusive lock on a lock file beside the store, such as
`store.sqlite.lock` with `flock`, before it opens the Harness. It refuses the turn with a clear
failure when another runner holds it. The daemon makes sure the last runner in the guest has exited
before it starts the next turn. A daemon restart ends the turn as `runner_lost` in the daemon, but
the runner's process in the imp may still run.

### Recovery on open after a crash mid-step

**Assumed:** pi-durable reruns a tool call declared `replay: "safe"` and gives the model an
`interrupted` error for any other.

**Evidence:** in `runs/pi-crash-slow.ndjson`, a writer was killed with SIGKILL during a tool with no
replay policy. The reopened Harness, after `resume()` and a resubmit with the same `requestId`,
committed a tool result with diagnostic `interrupted` ("Tool slow was interrupted and may have
partially run"). It then ran the next model request, and the submission settled `done`. The tool ran
once. In `runs/pi-crash-slow-safe.ndjson`, the same crash during a `replay: "safe"` tool reran the
tool on reopen, so it ran twice, and the run finished. The resubmit returned the existing submission
and queued no second input, as the README's Persist and Resume section says.

**Verdict:** holds.

**Change:** the runner submits each turn with `requestId` set to atc's session and turn number, so a
rerun of a `runner_lost` turn finds the same submission and never submits the prompt twice.

### `VACUUM INTO` as a snapshot while idle

**Assumed:** `VACUUM INTO` gives a consistent copy of the WAL database in one statement.

**Evidence:** in `runs/pi-snapshot.ndjson`, `VACUUM INTO` through `bun:sqlite` on an idle store
wrote a copy that passed `PRAGMA integrity_check`. The copy's journal mode is `delete`, and
pi-durable sets WAL again when it opens it. A new input on the copy ran and answered, after the
copied history. A copy taken while another process held a tool open also passed the check. Opened
later, it recovered that tool as `interrupted`, the same as after a crash.

**Verdict:** holds. A snapshot taken during a turn is consistent too: it restores like a crash at
that point.

### A read-only open

**Assumed** (by the spike's brief; no design states it): a process can open a store read-only.

**Evidence:** `openNodeSqliteStorage(path, { mode: 'read-only' })` fails, because the migration step
in `@earendil-works/chord`'s `sqlite/migrations.js` runs `CREATE TABLE IF NOT EXISTS` and
`INSERT OR IGNORE`: "attempt to write a readonly database". The README's way works. A writable
storage open under `Harness.open(..., { readOnly: true })` read the root conversation and refused a
submit with `ReadOnlySession`, beside a live writer too (`runs/pi-readonly.ndjson`). That open still
takes the write lock for a moment to run the migration step, and checkpoints the WAL on close. The
bytes of an idle store were unchanged.

**Verdict:** holds through the Harness option. The snapshot doesn't need it, because the design's
`atc durable-snapshot` runs `VACUUM INTO` directly.

### Bun

pi-durable's SQLite adapter imports `node:sqlite`. Every pi probe ran under Bun 1.4.3, whose
`node:sqlite` provides it, so the guest atc binary can host the runner.

### Usage

The README's Usage and Cost section says each conversation keeps running totals in `pi.usage`, per
`provider/model`, and that failed and aborted attempts count. Compute a turn's own usage in the
runner by difference, as with the SDK.

## pi-ai's credential lookup

**Assumed** (durable agent kind): pi-ai reads `ANTHROPIC_OAUTH_TOKEN`, and the broker swaps the
placeholder value on the hosts a secret covers.

**Evidence:**

- `dist/providers/anthropic.js` resolves `ANTHROPIC_AUTH_TOKEN` first, as a bearer header, then
  `ANTHROPIC_OAUTH_TOKEN`, then `ANTHROPIC_API_KEY`.
- `dist/api/anthropic-messages.js:874` treats a key as OAuth only when it contains `sk-ant-oat`.
  Only then does pi-ai send `Authorization: Bearer`, the `oauth-2025-04-20` and
  `claude-code-20250219` betas, the Claude Code user agent and the Claude Code system prompt.
- impz's placeholder is the fixed string `imp-broker-placeholder` (`secrets/render-credential.ts`).
  atc's subscription secret is a custom secret on `api.anthropic.com` with a bearer `authorization`
  header.
- The broker sets the rule's one header to the credential and leaves the guest's other headers
  (`tls/build-credentialed-headers.ts`), so it overwrites one header and swaps no placeholder value.

`runs/pi-auth.ndjson` shows what pi-ai sent for each environment:

| Variable                | Value                      | pi-ai sent                                                                  |
| ----------------------- | -------------------------- | --------------------------------------------------------------------------- |
| `ANTHROPIC_OAUTH_TOKEN` | `imp-broker-placeholder`   | `x-api-key: imp-broker-placeholder`, no OAuth betas, pi's user agent        |
| `ANTHROPIC_OAUTH_TOKEN` | `sk-ant-oat01-placeholder` | `Authorization: Bearer …`, OAuth betas, Claude Code agent and system prompt |
| `ANTHROPIC_AUTH_TOKEN`  | `imp-broker-placeholder`   | `Authorization: Bearer …`, no OAuth betas, pi's user agent                  |

**Verdict:** breaks with impz's placeholder. With it, the broker adds the real bearer header beside
an `x-api-key` that holds the placeholder, and the request lacks the OAuth betas.

**Change:** atc sets `ANTHROPIC_OAUTH_TOKEN` in the guest to a fixed dummy that contains
`sk-ant-oat`, such as `sk-ant-oat01-imp-placeholder`, and leaves `ANTHROPIC_AUTH_TOKEN` and
`ANTHROPIC_API_KEY` unset. The broker overwrites the bearer header with the real token on
`api.anthropic.com`. The one live run that the design already plans then checks that the API accepts
it.

## The impz GitHub App grant

**Assumed** (headless sessions, part 5): a grant can be narrowed to a repo's git paths as well as
its API paths, `/repos/<owner>/<repo>/**`.

**Evidence:**

- A grant carries one filter (`GrantSchema` in `packages/api/src/schemas/secret-schema.ts`). The
  broker reads it with the rule for the request's host (`proxy/create-broker-proxy.ts`), so one
  filter applies on every host of the `github` preset: `github.com`, `api.github.com` and
  `uploads.github.com`.
- A request outside the filter gets 403 before any credential is set (`tls/admit-request.ts`).
- The installation token is minted per secret, for the whole installation, with no `repositories` in
  the mint request (`secrets/oauth-refresher.ts:184`). The filter is the only narrowing.

`isRequestInFilter` (`tls/is-request-in-filter.ts`) matches exactly this:

- the method must be in `methods`, when the filter names any;
- the path is the URL parser's pathname, so the query is never matched, and a path holding `%2f` or
  `%5c` is refused;
- each pattern matches whole segments, case-sensitively: a plain segment matches only itself, `*`
  matches one non-empty segment, and a last `/**` matches the rest of the path, which may be empty.

`runs/impz-filter.ndjson` runs it over each request for `acme/widgets`:

| Request                                         | `/repos/acme/widgets/**` only | With the git paths below |
| ----------------------------------------------- | ----------------------------- | ------------------------ |
| git clone and push, `.git` remote, LFS included | refused                       | sent                     |
| git clone and push, remote without `.git`       | refused                       | sent                     |
| git, owner written `Acme`                       | refused                       | refused                  |
| REST on `acme/widgets`, release asset upload    | sent                          | sent                     |
| REST on another repo, `/user`, `/search/issues` | refused                       | refused                  |
| `POST /graphql`                                 | refused                       | refused                  |

The git paths are `/acme/widgets.git/**`, `/acme/widgets/info/refs`, `/acme/widgets/git-upload-pack`
and `/acme/widgets/git-receive-pack`. `runs/gh-requests.ndjson` shows that `gh pr view`,
`gh pr create`, `gh pr checks` and `gh issue view` each start with
`POST https://api.github.com/graphql`, and `gh api repos/acme/widgets/pulls` with the REST path.

**Verdict:** for git and REST paths, holds with a change. For `gh`, breaks. GraphQL names the repo
in the request body, which no filter reads, so a repo-scoped grant refuses every `gh pr` and
`gh issue` command.

**Change**, the first two for atc's design to state, the third for the owner to decide:

- The provider grants the four git patterns above, beside `/repos/<owner>/<repo>/**`, with the owner
  and repo written exactly as the session's remote URL writes them.
- The provider leaves `methods` out, since git needs GET and POST, and REST needs PATCH and DELETE
  too.
- Pick one way for agents to reach pull requests:
  - agents use `gh api` on REST paths and git only;
  - the grant adds `/graphql`, which reaches every repo the installation covers, and so weakens the
    case for `skipPermissions`;
  - each repo gets its own App installation, so the token itself covers one repo.

## Untested

These need a live model, a live GitHub App, or an imp:

- That the Messages API refuses a `StructuredOutput` tool whose `input_schema` is a top-level union.
- That the Anthropic API accepts a subscription token that pi-ai sends on its OAuth path, with the
  broker's bearer header in place of the dummy.
- A clone and a push from an imp through a filtered `github-app` grant, and a `gh` command refused
  with 403.
- An abort during a tool call that writes, and whether its resume repeats the call.
- What a first writer does when it commits after a second writer took over its store.
- Where the CLI writes its transcript when `env` has no `HOME`, outside a user namespace.
- `num_turns` and `duration_ms` under a resumed query: the fake runs show them per query, but a live
  run should confirm it.
