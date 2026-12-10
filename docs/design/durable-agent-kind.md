# A durable agent kind

- **Status:** draft

pi-durable is an agent harness that commits each step of a run as it goes: each model request, each
tool call's intent and its result. A process that dies mid-run reopens the store, and the run
carries on from the last commit. Add it to atc as the `pi` adapter, which has a headless capability
and no terminal one.

The daemon keeps each `pi` session's store in a SQLite file on its own machine, and is the only
process that writes it. Each turn runs the pi host, a command in the `pi` adapter's package, on the
session's target: in the imp for an imp target, beside the daemon for the local target. The host
runs pi-durable's Harness there, with the coding tools working on the target's files, and reaches
its store through pi-durable's `Storage` interface: each call crosses the session bridge to the
daemon as a method name and its arguments, never as SQL. The conversation therefore outlives the
imp, the host process and a daemon restart, and nothing is ever copied out of the guest or restored
into it.

This design builds on [headless sessions](./headless-sessions.md), which it needs in full: the
headless capability, `startProcess` on each provider, and the turn rules. Once the owner approves
it, build each part below from it. For the first trial, run a triage step on `pi` beside the same
step on Claude Code, and compare their outcomes, usage and failures.

```mermaid
flowchart LR
  daemon[daemon] -->|"startProcess: atc pi-host"| host[pi host on the target]
  host -->|"Harness, coding tools"| files[(the target's files)]
  host -->|"Storage calls over the session bridge"| server[the daemon's storage server]
  server --> store[(the session's store on the daemon's machine)]
  host -->|"turn lines on stdout"| daemon
  daemon -->|"transcript and usage reads"| store
```

## Parts

| Order | Part                                                                                      |
| ----- | ----------------------------------------------------------------------------------------- |
| 1     | the `pi` adapter, the pi host and the storage server, on the local target                 |
| 2     | the storage route on the imp's session bridge, and a bridge for `startProcess` on the imp |
| 3     | the transcript read from the store                                                        |

Part 1 ships alone and runs `pi` sessions on the local target. Part 2 turns them on for imp targets.
Part 3 can ship after part 1, in either order with part 2.

## Contracts

### The agent entry

```jsonc
// atc config. …existing fields
"authProfiles": {
  "claude": {
    "secret": "claude-setup-token",
    "host": "api.anthropic.com",
    "header": "authorization",
    "scheme": "bearer"
  }
},
"agents": {
  "pi": {
    "kind": "pi",
    "model": "anthropic/claude-opus-5-5",
    "auth": { "profiles": ["claude"] }, // on a target with a broker
    "apiKeyHelper": "~/.local/bin/claude-token" // on any other target, the local one included
  }
}
```

- `AgentKind` gains `'pi'`. The `pi` adapter's `planSpawn` is null, so an entry with `kind: "pi"`
  takes only `mode: 'headless'` spawns, on a target whose provider has `startProcess` and `relay`.
- The model is `<provider>/<model id>` from pi-ai's catalog, in the entry's or the spawn's `model`,
  as [the model and effort](./headless-sessions.md#the-model-and-effort) says. pi has no default
  model, so the `pi` adapter refuses a spawn that sets no model in either place, with `bad_args`.
  `effort` sets pi's thinking level: `off`, `low`, `medium`, `high` or `xhigh`. The agent list's
  `spawnOptions` reports both as supported for `pi`.
- The host takes three providers. The `pi` adapter picks the variable from the selected profile's
  host and header, and sets its value itself, as atc does for every placeholder; an entry sets no
  `placeholderEnv`:

  | Provider                | Profile's host and header                    | Variable                |
  | ----------------------- | -------------------------------------------- | ----------------------- |
  | Anthropic, subscription | `api.anthropic.com`, `authorization`, bearer | `ANTHROPIC_OAUTH_TOKEN` |
  | Anthropic, API key      | `api.anthropic.com`, `x-api-key`, raw        | `ANTHROPIC_API_KEY`     |
  | OpenAI, API key         | `api.openai.com`, `authorization`, bearer    | `OPENAI_API_KEY`        |

- The adapter's placeholder for `ANTHROPIC_OAUTH_TOKEN` starts with the subscription token prefix:
  pi-ai sends any other value as an API key, and only a value with that prefix takes pi-ai's OAuth
  path, whose bearer header the broker overwrites.
- Auth follows the gateway rule in the
  [brokered gateways guide](../guides/configuration/brokered-gateways.md): on a target with a
  broker, the session takes the broker's credential; on any other target, `apiKeyHelper` runs on the
  daemon's machine, and the daemon passes its output to the turn's process alone, in the model's
  provider's variable: `ANTHROPIC_OAUTH_TOKEN` for a value with the subscription token prefix,
  `ANTHROPIC_API_KEY` for another Anthropic value, and `OPENAI_API_KEY` for an OpenAI model. An
  entry with `auth` and no `apiKeyHelper` runs only on a broker target, and is refused elsewhere
  with `auth_target_unsupported`.
- The `pi` adapter refuses a model from pi-ai's `openai-codex` provider with
  `unsupported_operation`. That provider signs in to a ChatGPT plan from an OAuth store, sends no
  request with a plain key, and sends the account ID it decodes from its token in a header. Behind a
  placeholder, that ID would be made up.

### The pi host

The pi host is code in the `pi` adapter's package. The compiled atc binary runs it as `atc pi-host`,
so every target that has atc has the host, at the daemon's own version, with no second binary to
ready.

```ts
// @atc/harness-pi, the headless capability.
const plan = adapter.headless.planTurn(request);
// → { bin: '<the target's atc>', args: ['pi-host'],
//    env: { ATC_PI_SESSION: 's_7f2c', ATC_PI_TURN: '3', ATC_PI_TOKEN: '<the turn token>',
//      ATC_PI_BRIDGE: '<the session bridge socket>', … },
//    stdin: '<a PiTurnInput as one JSON line>' }
// args are `pi-host`, then the entry's args.

// @atc/harness-pi. The host's stdin.
interface PiTurnInput {
  readonly prompt: string;
  readonly cwd: string;
  readonly model: string; // the spawn's `model`, else the entry's
  readonly thinking: PiThinkingLevel | null; // the spawn's `effort`, else the entry's
  readonly tools: readonly PiToolName[]; // the tools to enable, after the permission mode
  readonly skills: readonly string[]; // skill folders
  readonly outputSchema: JsonSchema | null;
  readonly abortUnfinished: boolean; // true when previousFailure is 'stopped'
}

// The lines the host prints on stdout, one JSON object each, which the adapter's turn reader reads.
type PiTurnLine =
  | { readonly kind: 'started'; readonly conversation: string } // the agentSessionID
  | { readonly kind: 'output'; readonly text: string } // the answer's text as it streams
  | { readonly kind: 'end'; readonly end: TurnEnd };

// @atc/plugin-api, headless sessions' TurnRequest. …existing fields
readonly session: SessionID;
readonly turn: number;
readonly turnToken: string; // minted by the daemon for this turn alone
readonly previousFailure: TurnFailure | null; // the last turn's failure; null after a result or none
readonly bridgeSocket: string; // the session bridge's path on the host the turn runs on
```

Each turn, the host does these steps in order:

1. Opens a storage client on the bridge, sends the storage hello, and waits for the welcome.
2. Opens the Harness on that storage with the host's registry and settings, and takes the root
   conversation, which is the same one on every turn of the session.
3. Prints `started` with the root conversation's ID.
4. When `abortUnfinished` is true, aborts the run the stopped turn left, so a stop never resumes.
5. Reads the root's `pi.usage` document, for the difference in step 9.
6. Calls `resume()`, which carries on any run a lost turn left, and submits the prompt as an input,
   with the request ID `<session>:<turn>`.
7. Prints `output` lines as the answer streams.
8. Waits for the submission to settle.
9. Prints `end`, closes the Harness and exits 0.

- The submission's request ID makes a second admission of one turn's prompt return the first.
- The host's `settings.afterFailedRun` is `continue`, so a resumed run that fails leaves no input of
  this turn waiting.
- A submission that settles `done` ends the turn `result`: `result` is the answer's text, and
  `output` the schema tool's input when the turn has an `outputSchema`.
- A submission that settles `unanswered` ends the turn `failed` with `agent_error`, and `detail` is
  pi's `runFailure` reason and its detail, such as `model_error` and the provider's text.
- When the host's Harness fails on a storage error, the host prints no `end` and exits 1, and the
  daemon ends the turn `process_lost` by the turn rules.
- The host turns pi's automatic compaction on, with pi's defaults.

### The tools

```ts
// The pi host's registry.
registry.install(createCodingTools()); // read, write, edit, bash
registry.install(outcomeExtension(outputSchema)); // only when the turn has an outputSchema
registry.install(skillsExtension(skills)); // a section listing the turn's skills
env: ({ cwd }) => new NodeExecutionEnv({ cwd: cwd ?? input.cwd });
```

- The tools are pi-durable's own `read`, `write`, `edit` and `bash`, running on the target's files
  and processes through `NodeExecutionEnv`, with the turn's `cwd`.
- `tools` lists the tools the root conversation enables, from those four. The `pi` adapter refuses
  any other name with `unsupported_operation`, when it plans the turn.
- The tools keep the replay declarations pi-durable ships. A call cut off by a lost turn runs again
  only when its tool declares `replay: "safe"`; for any other, the model reads an `interrupted`
  error result and decides itself whether to run it again.
- With an `outputSchema`, the outcome extension adds one tool, `report_outcome`, whose parameters
  are the schema and whose result returns `control: { terminate: true }`, and a section that tells
  the model to end by calling it. The host takes the tool's validated input as `output`. A run that
  answers without calling it ends the turn `failed` with `agent_error`.
- The skills extension loads each skill folder with `loadSkillsFromDir` from pi's coding agent
  package, and renders them with `formatSkillsForPrompt` as one section. The section is the same on
  every turn of a session with the same skills, so the provider's prompt cache holds.
- The host enforces the permission mode by the tools it enables, and never in a `beforeTool` hook:
  pi-durable calls that hook twice for one execution and once for two.

### The permission mode

| `permissionMode`                 | The pi host                                                |
| -------------------------------- | ---------------------------------------------------------- |
| unset, `dontAsk`                 | enables the turn's `tools`; all four when `tools` is unset |
| `bypassPermissions`              | the same as `dontAsk`                                      |
| `plan`                           | enables `read` alone, whatever `tools` lists               |
| `default`, `acceptEdits`, `auto` | refused with `unsupported_operation`                       |

pi never asks a person before a tool runs, so the modes that wait for an answer or a classifier have
nothing to map to. A tool the conversation doesn't enable never reaches the model.

### Usage

```ts
// The host, at step 9. pi.usage holds the conversation's totals per `provider/model`, failed and
// aborted attempts included; the turn's usage is the difference across the turn.
const usage = subtractUsage(await readUsage(root), usageAtStart);
// → { inputTokens: 18_220, outputTokens: 2_410, cacheReadTokens: 120_000, cacheWriteTokens: 9_000,
//     costUsd: 0.42, turns: 6, durationMs: 0, models: { 'anthropic/claude-opus-5-5': { … } } }
```

- `inputTokens`, `outputTokens`, `cacheReadTokens` and `cacheWriteTokens` are pi-ai's `input`,
  `output`, `cacheRead` and `cacheWrite`.
- `costUsd` is pi-ai's `cost.total`, which it prices from its model catalog. For a subscription it
  is the list price of the tokens, not a charge.
- `turns` is the count of assistant entries the turn stored, aborted ones included.
- The usage covers a resumed run's work too, since that work ran in this turn's process.
- `durationMs` is the daemon's, by the turn rules.

### The storage server

The storage server is the daemon's side of each session's store. A storage connection reaches it as
a connection on the session bridge whose first line is the storage hello. The bridge routes each
connection by its first line, today to the hook bridge or to a granted client, and this design adds
the storage route beside them.

```ts
// The host's first line, and the daemon's answer.
{ kind: 'pi-storage', session: 's_7f2c', turn: 3, token: '<the turn token>', piDurable: '1.8.0' }
{ kind: 'pi-storage-welcome' } // or { kind: 'pi-storage-refused', reason: 'stale_turn' }

// Every later line is one frame part: a base64 slice of one structured clone value.
type FramePart = `${number} ${'more' | 'end'} ${string}`; // frame id, flag, base64 slice

// A frame's value.
interface StorageRequest {
  readonly id: number;
  readonly method: StorageMethod; // the name of a pi-durable Storage method
  readonly args: readonly unknown[];
}
type StorageResponse =
  | { readonly id: number; readonly ok: true; readonly value: unknown }
  | { readonly id: number; readonly ok: false; readonly name: string; readonly message: string };
// `commit` answers { result, receipts: [index, seq][] }, and the client replays the receipts to
// pi-durable's `receive` callback, in order, before it resolves.

// @atc/plugin-api, ExecutionProvider. …existing fields
interface ProcessSpec {
  // …existing fields
  readonly onRelay?: (relay: HarnessRelay) => void; // the session bridge, as a harness gets it
}
```

- The daemon keeps one store per session, at `<state>/pi/<session>/store.sqlite`, opened with
  pi-durable's `SqliteStorage` over atc's `bun:sqlite` driver.
- The daemon serves a connection only the store of the session in its hello, and only while that
  session's current turn number and token match the hello. A guest can't name another session's
  store, because the token is the session's.
- The daemon mints a fresh token for each turn, and passes it only in that turn's process
  environment.
- A hello whose turn or token isn't the session's current one gets `pi-storage-refused` with
  `stale_turn`, and the daemon closes the connection.
- When a second connection sends a hello with the current token, the daemon closes the first one.
- The daemon answers only the methods of pi-durable's `Storage` interface, and refuses any other
  name with an error response. A `close` from the host ends the connection; the store stays open for
  the daemon's reads.
- An error from the store keeps its `name` in the response, so the client rethrows a
  `StorageRequestError` as one, and pi-durable fails only that read.
- A lost connection rejects every call in flight, and pi-durable reads each as an unknown outcome:
  its Harness fails and closes.
- A frame part's slice is at most 512 KiB of base64, under the relay's 1 MiB line limit. A frame can
  be any number of parts.
- The daemon refuses a hello whose `piDurable` differs from its own pi-durable version, with
  `pi-storage-refused` and `version`.
- The daemon closes a session's store when no connection and no read has used it for 10 minutes.
- Each provider that declares `relay` carries the bridge for a `startProcess` process when its spec
  sets `onRelay`, as it does for a harness. On the local target the bridge is the daemon's reporter
  socket, which routes the storage hello the same way.

### The transcript

```ts
// @atc/plugin-api, AgentAdapter. …existing fields
// For an adapter whose transcript is a store the daemon holds, not log files on the host.
readonly readTranscript?: (session: SessionID) => Promise<readonly FullTranscriptRow[]>;
```

- The `pi` adapter reads the root conversation's entries from the session's store, and maps
  `pi.user`, `pi.assistant` and `pi.tool-result` to rows. Every other entry kind gives no row.
- An assistant entry whose stop reason is `aborted` gives a row marked as cut off, so a request that
  a lost turn sent twice reads as a cut-off answer, then the full answer.
- The daemon calls `readTranscript` when the adapter has it, and reads `logFiles` otherwise. A
  transcript read of a `pi` session works with the session's target asleep or gone.

## Constraints

- One process writes a session's store: the daemon. No process on a target opens it.
- A storage call from a stale host is refused before its tool runs: pi-durable commits a tool call's
  intent before `execute()`, and that commit fails on a refused connection.
- A daemon restart ends a running `pi` turn `process_lost`, by the turn rules. The host's storage
  calls then fail, its Harness closes, and it exits. The next turn's `resume()` carries on the cut
  run before it answers the new prompt.
- A cut model request counts as a failed attempt under pi's retry setting, so a turn lost four times
  in one request ends that run `interrupted`, and the next prompt still runs.
- A stop or a kill ends the turn `failed` with `stopped`, and the next turn aborts the run it left
  before submitting.
- A forget deletes the session's store folder. An imp's sleep, wake, loss or destroy changes nothing
  in the store; a turn on a new imp opens the same conversation.
- The working tree is the target's: a turn on a new imp has the conversation and the new imp's
  files.
- Every option a `pi` session takes applies the same on the local target and on an imp target.

## Builder decides

- The host's own names, how the turn reader renders `output` text, and how frame ids count.
- How the daemon's storage server queues calls from sessions that run at once.
- Test layout, including whether part 1's tests serve the store on a Unix socket before the bridge.

## Decisions

- pi-durable runs behind atc's agent port, as the `pi` adapter, with the headless capability only.
- The store lives on the daemon's machine, and the host reaches it over the session bridge by
  pi-durable's `Storage` interface. Nothing replicates, snapshots or restores a store.
- The first trial is a triage step on `pi` beside Claude Code.

## Designer's calls and assumptions

- **One store file per session.** A forget deletes one folder, which erases the conversation whole.
  pi-durable has no call that erases an entry, and nixie found the text of rows deleted by hand from
  a shared file left in its free pages until a `VACUUM`. A session's file holds only its own
  conversations, so the storage server limits a guest by the file it opens. One file per daemon
  would save open handles and give one place to back up; the idle close keeps the handles few.
- **The host runs as `atc pi-host`, from code in the `pi` adapter's package.** The daemon installs
  atc in the guest for a `pi` turn, as the
  [headless capability](./headless-sessions.md#the-headless-capability) says, at the daemon's own
  version, so the host and the storage server always share one pi-durable version. A separate host
  binary would need its own readying and its own version check.
- **A per-turn token, not only the newest connection.** nixie's spike stopped a stale guest by
  answering only the newest connection. The token also refuses a host that outlived a turn the
  daemon has already ended, even when it reconnects first.
- **A submit during a turn queues its own turn, and never steers.** pi's `whenBusy: "steer"` joins
  the running work, which would merge two prompts into one turn, and atc never does that.
- **Frames are base64 lines of structured clone values.** nixie's spike used structured clone, which
  keeps `undefined`, bigint and byte arrays that JSON loses. atc's relay carries lines, so each
  frame is cut into lines. The daemon and the host run on one Bun, so they read the same format.
- **No fallback models.** pi-ai's catalog adds a `fallbacks` field and a beta header for some
  Anthropic models; the host defines each model with an empty `compat.allowedFallbackModels`, so a
  turn runs on the model the session names and its usage holds one model.
- **The storage facts come from nixie's spikes, with pi-durable 1.8.0 on Bun and a scripted model.**
  In [pi-durable in a guest](https://github.com/zgeoff/nixie/tree/main/research/pi-durable-guest),
  all 32 storage conformance cases pass through a socket that carries `Storage` calls, and a kill of
  the guest or the host at each point in a turn ends with one finished answer. In
  [pi-durable with its own file](https://github.com/zgeoff/nixie/tree/main/research/pi-durable-own-file),
  a host that answers only the newest connection stops a stale guest, a 1.7.0 store opens on 1.8.0
  with work in flight and resumes, `beforeTool` runs a different number of times than the tool, and
  a new guest process reads the whole prompt from the provider's cache. The
  [study](https://github.com/zgeoff/nixie/tree/main/research/durable-harness-study) holds the rules
  behind pi-durable's recovery.
- **Assumed: the session bridge carries a long storage connection as well as a Unix socket does.**
  nixie's spikes ran both sides on one machine. The
  [reverse forward spike](https://github.com/zgeoff/nixie/tree/main/research/tools-reverse-forward)
  measured an imp's reverse forward at 0.9 ms median per round trip, with streamed chunks passing at
  once and the forward reopening after a wake. Before part 2, run one turn with a tool call on an
  imp, kill the daemon mid-tool, and check that the next turn ends with one answer. When the bridge
  drops lines or holds them, carry storage on its own reverse forward with length-prefixed frames,
  as nixie's spike did.
- **Assumed: a kill during a commit leaves the store whole.** pi-durable's commits are atomic SQLite
  transactions, and an unknown outcome reopens on the stored state. nixie's spikes didn't kill a
  process inside a commit. Check it in part 1's tests by closing the connection between a commit's
  request and its answer.
- **Assumed: one daemon serves the storage of several running turns without slowing them.** pi
  stores a streaming answer at most about once a second, and `bun:sqlite` writes on the daemon's
  main thread. nixie measured no load. Before part 2, run 10 `pi` turns at once and check the
  daemon's request latency.
- **Assumed: the Anthropic API takes the subscription token on pi-ai's OAuth path, with the broker's
  bearer header in place of the placeholder.** The
  [agent session facts spike](https://github.com/zgeoff/atc/tree/spike/agent-session-facts/docs/design/headless-sessions/spikes/agent-session-facts)
  showed pi-ai's side, and nixie's spike sent live requests on a Claude token. Check with one run
  through an imp's broker before part 2 ships. When it fails, the `pi` entry takes an API key
  profile.
- **Assumed: pi's tool parameters take a draft-07 JSON Schema as the outcome tool's parameters.**
  pi-ai validates tool arguments against the tool's schema. Check with the outcome tool and a schema
  that has a nested object, before part 1 ships. When it refuses one, convert the schema to
  pi-schema in the host.
- **Assumed: the coding agent package's skill loader runs in the host.**
  `@earendil-works/pi-coding-agent` 1.8.0 exports `loadSkillsFromDir` and `formatSkillsForPrompt`,
  checked in the published package.

## Open questions

None.

## Accepted risks

- **A lost turn can repeat a tool call's outside effect.** A `replay: "safe"` call cut off by a lost
  turn runs again, and a cut unsafe call can be run again by the model after its `interrupted`
  error. A tool that pushed or posted can do it twice. It reaches the owner of the outside system,
  who sees the repeat. The first trial runs triage, which has no outside effect. Make the tools of a
  later step with effects idempotent, as pi-durable's own docs ask of a replay-safe tool.
- **A daemon restart stops every running `pi` turn.** It reaches the program that spawned each
  session, which sees `process_lost` and submits again; the next turn carries on from the last
  commit.
- **A stopped turn's tokens count on no turn.** A stop kills the host before it prints `end`, so the
  aborted request's usage shows in `pi.usage` and never in a turn's end. It reaches a spend report
  as a small undercount after a `stopped` end the program can see.
