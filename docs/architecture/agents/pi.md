# The pi agent

A `pi` session runs [pi-durable](https://www.npmjs.com/package/@earendil-works/pi-durable), an agent
harness that commits each step of a run as it goes: each model request, and each tool call's intent
and result. A process that dies mid-run leaves its run in the store, and the next process that opens
the store carries the run on from its last commit. atc keeps that store on the daemon's machine and
lets only the daemon write it, so the conversation outlives the turn's process and every target the
session runs on. The `pi` adapter has a headless capability and no terminal, so a `pi` session takes
only headless spawns.

```mermaid
flowchart LR
  daemon[daemon] -->|"each turn: atc pi-host"| host[pi host]
  host -->|"coding tools"| files[(the session's files)]
  host -->|"storage calls over the session bridge"| server[the daemon's storage server]
  server --> store[(the session's store file)]
  host -->|"turn lines on stdout"| daemon
  daemon -->|"transcript reads"| store
```

See [headless sessions](../../design/headless-sessions.md) for the turn rules every headless adapter
shares, and [adapters](./adapters.md) for the registry and the spawn options. See
[a durable agent kind](../../design/durable-agent-kind.md) for the design behind it.

## The pi host

Each turn runs `atc pi-host`, a command of the atc binary, so the host always runs the daemon's own
pi-durable version. On an imp target, the host runs from the atc that the daemon readies in the
guest at its own version, as it does for a Claude session's hooks
([the guest folder](../execution/imp-provider.md#the-guest-folder)). The host starts in the
session's working directory on every target. The adapter passes the turn's options as one JSON line
on stdin, and the session, the turn number and the turn token in the environment. The host dials the
session socket that the provider sets for every turn.

The host prints a `started` line with the root conversation's ID, `output` lines with each answer's
text as it streams, and an `end` line that carries the turn's typed end. The host reads the streamed
text from the partial answer that pi-durable commits while the model answers, and ends an answer's
line once the whole answer is stored.

The host submits each prompt with the request ID `<session>:<turn>`. pi-durable returns the first
submission for a second admission of the same request ID, so a host that runs twice for one turn
never answers its prompt twice. Before it submits, the host calls `resume()`, which carries on any
run that a lost turn left, so the next turn finishes the cut work and then answers its own prompt.
When the previous turn ended `stopped`, the host aborts that turn's run first, so a stopped run
never resumes, unless the daemon restarted since the stop ([turn ends](#turn-ends)).

A host that loses its storage connection, or whose hello the server refuses, prints no `end` and
exits 1, and the daemon ends the turn `process_lost`. The host never ends such a turn itself,
because pi-durable reads a call with no answer as an unknown outcome and closes the Harness. For an
error that the store answers with, such as a failed read, see
[the storage server](#the-storage-server).

On the local target, the host runs on the daemon's machine, so it runs the entry's `apiKeyHelper`
itself and hands its output to pi-ai as the model's provider's variable: `ANTHROPIC_OAUTH_TOKEN` for
a subscription token, `ANTHROPIC_API_KEY` for another Anthropic key, and `OPENAI_API_KEY` for an
OpenAI model. The key never reaches a file, and neither the key nor the turn token reaches a tool's
command: the host takes both out of the environment its commands inherit. pi-durable starts each
tool command in a process group of its own, so the host kills the commands still running before it
exits, a stop's SIGTERM included.

On an imp target, the session takes the broker's credential for the entry's `auth` profiles, as the
[brokered gateways guide](../../guides/configuration/brokered-gateways.md) says, and the turn runs
no key helper. The adapter sets each profile's variable to a placeholder, which the broker replaces
on the wire: `ANTHROPIC_OAUTH_TOKEN` for an Anthropic bearer profile, whose placeholder starts with
the subscription token prefix so that pi-ai takes its OAuth path, `ANTHROPIC_API_KEY` for an
Anthropic `x-api-key` profile, and `OPENAI_API_KEY` for an OpenAI profile. The local target reaches
no broker, so atc refuses an entry with `auth` and no `apiKeyHelper` there, with
`auth_target_unsupported`.

## Tools and the permission mode

The host enables pi-durable's own `read`, `write`, `edit` and `bash` tools, and enforces the
permission mode by the tools it enables: `plan` enables `read` alone, and `dontAsk` and
`bypassPermissions` enable the turn's tools. The adapter refuses `default`, `acceptEdits` and `auto`
with `unsupported_operation`, because pi never stops to ask a person. Keep the mode in the tool
list, never in a `beforeTool` hook: pi-durable can call that hook twice for one execution, and once
for two.

The tools keep the replay declarations pi-durable ships. A call that a lost turn cut off runs again
only when its tool declares `replay: "safe"`. For any other tool, the model reads an `interrupted`
result and decides itself whether to run the call again, so a tool with an outside effect can repeat
it.

A turn with an `outputSchema` gets one more tool, `report_outcome`, whose parameters are the schema
and whose call ends the run. A run that answers without calling it ends the turn `failed` with
`agent_error`. The host lists the turn's skills in one prompt section that renders the same on every
turn, so the provider's prompt cache holds.

## Usage

pi-durable keeps the conversation's usage totals per model in a `pi.usage` document, failed and
aborted requests included. The host reads the totals before and after the turn and reports the
difference, so a turn's usage covers the cut work a resumed run finished in that turn. A stop kills
the host before it prints `end`, so the stopped request's tokens count on no turn.

## The transcript

The daemon reads a `pi` session's transcript from the session's store, never from a file on the
target, so a full read works the same while the target is asleep or after it is gone. The adapter
reads the root conversation's entries in order and gives a row for each prompt, answer and tool
result. It gives no row for pi-durable's other entries, such as a system prompt change, a reset or a
compaction summary.

When a turn is lost while the model streams its answer, the transcript holds the part of the answer
that pi-durable had stored, marked `truncated`. When a later try of the request finishes, its answer
follows as its own row. After the fourth lost try the run ends `interrupted` without another try,
and no answer follows the cut one. A session that has run no turn yet reads as an empty page. An
image in a prompt or a tool result reads as an `omitted` part with the image's size.

A `pi` session has no log files, so `session.export` answers `unsupported` for it. The daemon
refuses a summary transcript read for it, as for every agent but Claude. For the page and cursor of
a full read, see [full transcripts](../protocol/events.md#full-transcripts-and-the-session-export).

## The storage server

The daemon keeps one SQLite file per session, at `pi/<session>/store.sqlite` in the state directory,
opened through pi-durable's `SqliteStorage` over `bun:sqlite`. No process on a target opens the
file. A forget deletes the session's `pi/<session>/` folder, which erases the conversation whole. A
folder that fails to go is logged, and the forget still succeeds, as for the session's
[state folder](../daemon/fleet-and-restore.md). The daemon closes a store that has had no connection
and no transcript read for a while, and opens it again on the next hello or read.

The host reaches its store over the session bridge. On the local target the bridge is the daemon's
reporter socket. On an imp target it is the guest's socket that impd forwards to the daemon for the
turn's process ([the session bridge](../execution/imp-provider.md#the-session-bridge)). Both route
each connection by its first line, so a connection whose first line is the storage hello reaches the
storage server. The store never leaves the daemon's machine, so it stays whole through the imp's
sleep, wake, cold boot and destroy, and a turn on a new imp opens the same conversation.

The daemon closes a storage connection once the host has sent its last line, so impd frees the
forwarded connection when the host exits. After the hello, each line is one part of a frame: a slice
of a structured clone value in base64, cut short enough to pass the relay's line limit. A frame can
be any number of parts. Structured clone keeps `undefined`, bigints and byte arrays, which
pi-durable's records hold and JSON loses.

The daemon mints a token for each turn and passes it only in that turn's process environment. The
storage server serves a connection only while its hello's turn number and token match the session's
running turn, and checks again before each call. Any other hello gets `pi-storage-refused` with
`stale_turn`, and the daemon closes the connection. The daemon drops the token when it records the
turn's end, before the process is gone. A host that outlived its turn therefore reaches no store and
starts no tool, because pi-durable commits a tool call's intent before the tool runs, and that
commit fails on the closed connection. A second connection with the current token closes the first.

The storage server answers only the methods of pi-durable's `Storage` interface, and answers any
other name with an error. A `close` from the host ends the connection, and leaves the store open. A
`commit` answers with its result and the receipts it took, and the host's client replays the
receipts to pi-durable in order before the call resolves. An error from the store keeps its name in
the answer, so the host's client throws it as the same error, and pi-durable fails only that read. A
hello from another pi-durable version gets `pi-storage-refused` with `version`, because the host and
the store must read one record format.

## Turn ends

| What ends the turn                   | The turn's end                                                  |
| ------------------------------------ | --------------------------------------------------------------- |
| the submission settles `done`        | `result`, with the answer, and the outcome when it has a schema |
| the submission settles `unanswered`  | `failed` with `agent_error`, and pi's failure in `detail`       |
| the host exits unasked with no `end` | `failed` with `process_lost`; the next turn resumes the run     |
| a daemon restart                     | `failed` with `process_lost`; the next turn resumes the run     |
| a stop or a kill                     | `failed` with `stopped`                                         |

The daemon keeps the failure of the session's last turn only in memory. After a daemon restart it no
longer knows that the last turn stopped, so the next turn resumes whatever run the store holds, a
stopped run included.
