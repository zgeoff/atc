# Sessions

A session is one agent CLI the daemon hosts, under an atc session id that the daemon mints at spawn
and keeps for the session's whole life. The session core holds what every agent shares: the state,
the name, the parent link and the lifecycle. Everything that differs between agents comes from the
session's [adapter](../agents/adapters.md). A session's `mode` is `pty` when it runs in a terminal,
or `headless` when it has none and each turn runs the agent CLI as one process that prints
structured output.

[Fleet and restore](./fleet-and-restore.md) covers how a session survives a daemon restart, and
[terminals](./terminals.md) covers its screen and input.

## State

A session's state comes from its agent's hook reports. Two of the owner's own actions change it too,
opening the session and submitting a prompt. So does a menu on the screen of a Claude session that
has not started yet ([waits before the agent starts](#waits-before-the-agent-starts)). The agent's
hooks report each turn's start, end and pending prompt on the reporter socket, the adapter maps each
report to one of a closed set of kinds, and the session core applies it:

```mermaid
stateDiagram-v2
    [*] --> working: spawn
    working --> blocked: permission prompt
    working --> done: turn done
    working --> error: turn failed
    blocked --> working: prompt submitted
    error --> working: prompt submitted
    done --> working: prompt submitted
    idle --> working: prompt submitted
    done --> idle: opened, or marked read
    working --> exited: harness ends
    blocked --> exited: harness ends
    done --> exited: harness ends
    error --> exited: harness ends
    idle --> exited: harness ends
```

The words are those of the
[Program Status Protocol](https://superlogical.com/rex/docs/build/program-status), with `exited`
added, which the protocol has no word for:

| State     | Meaning                                                                           |
| --------- | --------------------------------------------------------------------------------- |
| `idle`    | The agent waits for a prompt, and nothing is unseen.                              |
| `working` | A turn runs.                                                                      |
| `blocked` | The agent waits for the owner. `kind` says for what, when atc knows.              |
| `done`    | A turn finished, and the owner has not looked yet.                                |
| `error`   | A turn failed. The error text is the session's message and its detail.            |
| `exited`  | The daemon holds no harness, a harness suspended inside a sleeping host included. |

| Hook                                | State set                                             |
| ----------------------------------- | ----------------------------------------------------- |
| `UserPromptSubmit`                  | `working`                                             |
| `Stop`                              | `done`, or `idle` when the owner has the session open |
| `StopFailure`                       | `error`, with the failure as the detail               |
| `Notification`, a permission prompt | `blocked`, with `kind` `permission`                   |
| an idle `Notification`              | none, but it ends a dismissed prompt, as below        |
| every other `Notification`          | none: the report only carries the agent session id    |

A permission prompt from Codex's `PermissionRequest` and from Grok's permission notification set the
same state. A Grok `StopFailure` sets `error`, and its `StopCancelled` sets `done`.

An agent that writes [status reports](../agents/agent-integration.md#status-reports) sets these
states itself. Its root record gives the state, `kind`, `progress` and message, and its other
records list in the session's descriptor as `statusRecords`: each record's `id`, state and the
`kind`, `progress`, `app`, `title` and `message` it carries, with no field for an absent one. A
client reads them with `session.list` and sees each change in a `SessionState` event. An agent whose
process ends loses its `working` and `blocked` records, so a finished session lists only the records
that are finished. The text of a record comes from the agent, so a client treats it as untrusted.

A session lists as `exited` whenever the daemon holds no running harness for it, and otherwise with
the state its hooks last reported. An end report from a live terminal never marks the session
exited, because resuming inside Claude Code ends one agent session and starts another in the same
process: only the pseudo-terminal closing does.

Opening a `done` session in the terminal UI, and `atc_session_mark_read`, move it to `idle`. A later
state change replaces that. A `blocked` session stays `blocked` until its wait ends, and an `error`
session stays `error` until the next prompt, whether or not the owner has seen it. Neither opening
nor marking read changes them. The overlay sorts `blocked` sessions first, then `error`, which is
the whole of atc's attention routing.

A permission prompt from a hook sets `kind` to `permission`. While that holds, the daemon refuses to
type a line into the session, since the carriage return would approve the action
([terminals](./terminals.md#submitting-a-line)). A wait that the screen found, such as the
folder-trust dialog, sets no `kind` and refuses no line. A state change drops `kind` and `progress`,
so a later report starts from none.

An idle notice, which Claude Code sends while the agent waits at its prompt, sets no state in any
session but a `blocked` one. There it ends a prompt the owner dismissed, and the session moves to
`idle`, so the next line is typed. An idle notice never moves a `working`, `done` or `error`
session.

The daemon drops a hook report whose agent differs from the session's agent. A harness nested inside
a session inherits the session's environment, so without that check a nested agent would report as
the session it runs in.

### A failed turn

Claude Code ends a turn with its `Stop` hook. A turn that ends in an API error, such as a usage
limit, runs the `StopFailure` hook in its place. The adapter maps `StopFailure` to an error report
that carries the error text. The daemon moves the session to `error`, and the error text becomes the
session's message and its detail.

After a failed turn, the agent waits at its input line. Claude Code's idle notification, which it
sends while it waits for the owner to type, sets no state, so the session stays in `error` with its
error text until the next prompt, which moves it to `working`.
[Restoring the fleet](./fleet-and-restore.md#restoring-the-fleet) gives the state a revived session
comes back in.

### Waits before the agent starts

Claude Code runs no hook while a dialog it shows before its start waits on the owner, such as the
folder-trust check, so no report shows that wait. Until a Claude session reports its start, the
daemon reads its screen each time the output goes quiet. A menu on the screen moves the session to
`blocked` and writes a blocked event to the session's events, which an event subscriber sees as the
session waiting on the owner. When the menu leaves the screen, or the start report arrives, a
session that was `done` goes back to `done` with its earlier message, because the dialog started no
turn. Any other session goes to `working`, even one that was `idle`. When the session has already
sent a status report, the daemon takes its state from the reports instead. The start report also
ends the screen reads, since every dialog before the start is answered by then.
[Restoring the fleet](./fleet-and-restore.md#restoring-the-fleet) gives the state a revived session
comes back in.

## The adapter a session runs on

The registry pins the adapter object to a session when the session is spawned, restored, or woken,
and drops the pin when the session is removed. Every lookup about an existing session reads the pin
through `findSessionAdapter`; only a lookup that starts something, such as a spawn or a restore's
check for a restorable agent, reads the current adapters through `findAdapter`. A SIGHUP reload
replaces the adapters, so a running session keeps the behaviour it started with, a message bridge
included, and a removed entry still serves the sessions already running on it. A session with no pin
falls back to the current adapter for its agent id.

A wake starts a session on the current adapter, so its transcript and plugin-folder checks read that
adapter, and the pin moves to it only once the new terminal has started. A wake that is refused or
withdrawn leaves the old pin in place.

## Names

The agent is the naming authority. A name the owner sets inside the agent, such as Claude Code's
`/rename`, beats a name typed at spawn, which beats the agent's own summary. The adapter reads the
name from the agent's own files after each report that can change it, so atc never invents a name of
its own.

## Lifecycle layers

Every session descriptor carries four lifecycle layers, each owned by one actor, and the listed
state derives from them and the attention:

| Layer        | Values                                         | Owned by                           |
| ------------ | ---------------------------------------------- | ---------------------------------- |
| `desired`    | `run`, `sleep`, `stop`                         | the owner's last request           |
| `vm`         | `none`, `awake`, `asleep`, `unknown`           | the last host state the daemon saw |
| `harness`    | `running`, `suspended`, `exited`               | the agent process                  |
| `attachment` | `local`, `attached`, `reattaching`, `detached` | the daemon's link to the output    |

A local session has `vm` `none` and `attachment` `local`. A `suspended` harness is a process kept
inside a sleeping host, which a revive brings back as it was. `reattaching` marks a remote harness
whose connection dropped while the daemon reconnects to it
([the imp provider](../execution/imp-provider.md#reconnecting)).

A descriptor whose `harness` is `exited` also carries `endConfirmed`. It is `false` while the daemon
has not seen the agent exit: the harness ended for any reason other than an exit, such as the
reconnect that gave up on a host that stopped answering, and the process may still run on the host.
A stop reads `false` too, from the stop until the harness reports its exit. It is `true` for an exit
the daemon saw. A session that attaches a harness again leaves the unconfirmed set, so its next
descriptor has no `endConfirmed`, which is also absent while `harness` is `running` or `suspended`.
A client that reads `exited` with `endConfirmed` `false` should not treat the session as finished.

## The host a session runs on

A session that runs on a VM host carries `host` in its descriptor, so a service that gets a request
from a session can check that the request came from the machine that runs it. A local session has no
`host` key.

| Field    | Holds                                                                   | Absent when                        |
| -------- | ----------------------------------------------------------------------- | ---------------------------------- |
| `name`   | the host's name on its provider                                         | never                              |
| `id`     | the provider's id for the host, which a new host of that name never has | the daemon has not read it yet     |
| `issuer` | the identity issuer of the provider's daemon                            | the provider's daemon reports none |

The daemon asks the session's provider for these facts each time it builds a descriptor, and the
provider answers from its own record without a call out. A sub-session that shares its parent's host
reports the parent's `host`, because the machine is the trust boundary.
[The imp provider](../execution/imp-provider.md#the-host-identity) covers where the imp values come
from.

## The place a session runs in

A session's place is where its agent runs: one remote service, such as an imp service, or one
daemon's execution target. A client groups sessions by place, so sessions that two daemons run on
one imp service show as one group. Every descriptor carries `place` and `canDestroyHost`, in the
answers to `session.list`, `session.get` and `session.spawn` and in each event that carries a
descriptor. The gateway passes both through unchanged. Both fields are optional in the contract.

| Field            | Holds                                                                                                          |
| ---------------- | -------------------------------------------------------------------------------------------------------------- |
| `place.key`      | the id a client groups sessions by; two daemons that reach one remote service send one key                     |
| `place.label`    | the `label` of the session's [target](../execution/targets.md) in the config, else the target id               |
| `canDestroyHost` | whether forgetting the session would delete its host: this session's spawn made the host, and forget allows it |

Each execution provider can declare a `place` rule for its targets. A target whose provider declares
a shared place gets the key `<provider id>:<rule version>:<hash>`, where the hash covers only the
options that name the remote service. Every other target gets `daemon:<daemon id>:<target id>`. atc
percent-encodes each part, so a colon inside a part never reads as a separator.

| Provider    | Scope  | Rule version | Options the key hashes |
| ----------- | ------ | ------------ | ---------------------- |
| `imp`       | shared | `place-v1`   | `url`                  |
| `docker`    | daemon |              |                        |
| `sprites`   | daemon |              |                        |
| `local-pty` | daemon |              |                        |

A provider with no `place` rule gets daemon scope. A sprites target gets daemon scope though its
machines run remotely, because its options name the API and not the account's org: a key built from
them would put every sprites account in one place. Two imp accounts on one imp service are one
place, because imp's key covers only `url`.

atc hashes the options in a place rule the way it hashes a target's options for the target's
[identity](../execution/targets.md#binding-to-a-target): keys sorted at every depth by code unit, so
two daemons with different locales sort alike, then JSON, then sha256. The key keeps the first 16
hex characters. The place key stays separate from the target's identity, because the identity hashes
every option that finds a target's machines again, such as imp's `tokenFile`, which differs between
two daemons that reach one service.

Before hashing, a provider writes each URL through `formatPlaceURL` in `@atc/plugin-api`, so
`https://imp.example.dev/`, `https://IMP.example.dev:443` and `https://imp.example.dev./` give one
key. The function lowercases the scheme and the host, and drops a default port, a trailing dot on
the host, trailing slashes on the path and an empty fragment. It keeps the query. A string that does
not parse as a URL with a `scheme://` keeps its own spelling, trimmed of spaces.

A target entry in the config holds `provider`, an optional `label`, and the provider's options. atc
takes `label` out of the entry before it passes the options to the provider, so the label changes
neither the target identity nor the place key.

`canDestroyHost` is false when the provider has no hosts to delete, as for a local session, when
another session's spawn created the host, and when the provider's `capabilities.destroy` is false.
The daemon fills both fields from the same check that `session.forget` runs before it deletes a
host. The check refuses a session with `target_changed` in two cases:

- the session was saved under an earlier config of its target, so its saved target identity differs
  from the target's identity now;
- the session's binding has no version, and fleet restore could not confirm it against the host.

For a session the check refuses, `canDestroyHost` is false, and the session gets the place key
`daemon:<daemon id>:<target id>:<saved target identity>`, so it never joins the place its target has
now.

## Sub-sessions

A sub-session is a session spawned with a parent. `atc mcp` started inside a local session reads
that session's id from its environment and passes it as the parent, and a spawn can opt out to make
a top-level session instead. A session inside an imp reaches no daemon socket. It spawns
sub-sessions itself only when its spawn granted it atc access
([principals](../protocol/principals.md#a-sessions-atc-access)), and otherwise its sub-sessions come
only from a client that names it as the parent. The parent link holds a set of sessions together:

- A sub-session lists under its parent and sorts among its siblings alone, so its attention never
  moves the parent's row.
- It pins with its parent, so a forget that refuses pinned sessions refuses it while the parent is
  pinned, unless the forget comes from the parent itself. A kill of the parent ends its live
  sub-sessions, or, on a host that can sleep, suspends them with the host.
- The set stays one level deep: a spawn whose parent is itself a sub-session lands beside it.
- The fleet stores the link by the parent's atc session id, so a restore brings the whole set back.

The pin exists so that a session someone means to keep is never forgotten by mistake. A session that
spawned sub-sessions is the one that knows when their work is done, so the pin it passes down guards
them against every other caller but not against itself. The daemon takes the caller from the
connection: the session the connecting process runs inside, or the session its handshake gives. A
client outside any session, such as the TUI or a remote MCP client, gets the refusal like any other
caller.

A sub-session can also carry a pin of its own, which guards it from every caller, its parent
included. A forget of the parent then keeps that sub-session, dead or live, as a top-level session
instead of dropping it with the parent.

An update with a null parent detaches a sub-session: it becomes top-level, so its own pin, kill and
forget apply, and the former parent keeps its pin. The update moves no session under another parent.
A sub-session inside its parent's imp is refused a detach and a pin of its own, because a kill or
forget of the parent still sleeps or destroys that imp with the sub-session in it. Detaching splits
one tree in two, which can bring the parent back within a principal's reach
([principals](../protocol/principals.md#reach)).

A sub-session runs on the default target unless its spawn sets one, and never inherits its parent's
target. On an imp target it shares its parent's host only when its target matches the parent's
binding ([the imp provider](../execution/imp-provider.md)).

## Ending a session

Ending a session is always an explicit request, never a side effect of a client disconnecting. What
a kill does depends on what the session's target can do with its host:

- **Kill of a live session.** It ends the harness and the harnesses of its live sub-sessions, and
  the session lists as exited. The daemon writes the fleet before it answers, so the stored fleet
  never lags a kill.
- **Kill of a session that owns a host that can sleep.** It puts the host to sleep instead of ending
  anything, so every harness on it stays suspended inside, and a revive wakes the host and finds the
  harness as it was. A host that another owner keeps awake refuses to sleep, and the daemon never
  forces it, so the kill fails and the session keeps running.
- **Second kill of a dead session.** It forgets the session: the daemon drops it and its dead
  sub-sessions from the list and the fleet, except a sub-session with a pin of its own, which stays
  as a top-level session.
- **Forget on a target that can destroy its host.** A second kill of any session on such a target
  refuses. Destroying a host destroys everything on it, so a forget of the session that owns the
  host takes two calls: the first returns a confirm token that belongs to one session, works once
  and expires quickly, and the second destroys the host with every session on it. A sub-session on
  its parent's host destroys nothing, so one forget call removes it.

A forget can refuse a pinned session or a live one in the same step that forgets it, when the caller
asks, so a pin or a revive that lands first wins. That pin check skips a pin a sub-session inherits
when the caller is its parent, and never skips a pin of the sub-session's own. A stop-only kill ends
a live session and leaves an exited one listed, for a caller that must never remove a session by
mistake.

## Headless handoff

A Claude, Codex or Grok session can move between its terminal and headless turns. Ejecting kills the
terminal and keeps the session as a headless run that works unattended. Adopting resumes the same
agent session in a fresh terminal. The handoff works because a headless turn runs the same CLI,
which resumes the agent session from its own session store. The handoff is sequential, so the
terminal and the headless run never run the same agent session at once.

The adapter plans each headless turn, and the daemon runs it. For each turn, the adapter's headless
capability returns a command, the files the turn needs, and a reader. The command, such as
`claude -p --output-format stream-json` or `codex exec --json`, resumes the agent session on each
turn after the first. The reader turns each line the command prints into the turn's agent session
id, its output for the session's screen, a conversation reset, or its end. The daemon writes the
files, such as Codex's output schema, into the session's own folder on its host. It then starts the
command through the target provider's `startProcess`, with the session's environment and the prompt
on standard input, and feeds each line of output to the reader. When a stop arrives while the daemon
writes the files, the daemon starts no process. When the process exits with no end, the daemon asks
the reader for the end its lines imply, such as a usage limit that Claude reported before it exited
with no result. The next queued turn starts once the previous turn's process has exited. Claude's
capability writes the hook settings file and the `atc-bridge` mod when it plans its first local
turn, through the same writers as Claude's terminal launch.

For what each agent's turn sets up, such as a session's own Codex home, see
[Agent integration](../agents/agent-integration.md).

Before each turn on a remote host, the daemon readies the host through the guest setup that a
terminal launch there uses, as an adopt does. Claude's plan for that turn wraps its command in the
guest's terminal launch, so it signs in the same way, and carries the settings file and the mod in
its files, which the daemon writes into the session's guest folder before the process starts. The
turn's process takes the terminal plan's environment with its own laid over it. When the session
takes its credential from the broker, the process starts only once the host's binding admits it, as
a terminal start does. Each turn's start takes a new bridge binding, and the host relays the
process's hook reports and atc MCP connections to the daemon under it.

Grok's capability runs each turn as `grok -p --output-format streaming-messages-json` with the agent
entry's args, the session's model, effort, tools and permission mode in place of the entry's own,
and `GROK_HOME` set to a home of the session's own, in the session's folder on its host. The turn's
command makes that home and links the owner's `auth.json`, `config.toml` and `sessions` folder into
it before it starts Grok. It makes the owner's `sessions` folder first when the owner has none yet,
as a first Grok terminal would. The home's `skills` folder is its own, and links the session's
skills, then each of the owner's that no session skill shadows. The turn's plan, the launch script
and the stream reader are in the Grok adapter's
[headless folder](../../../packages/harnesses/grok/src/headless/). Through the linked `sessions`
folder, a Grok terminal and a headless turn of the same session share one agent session store, so an
eject or an adopt resumes the same conversation.

A headless run has no terminal hooks, so the daemon writes its turn events to the trail itself: a
working event when the run starts, then a done or an error event when it ends. Hook reports that
arrive for a headless session stay out of the trail, so a gateway agent's own hooks never duplicate
those events. A failure report is the one hook that still sets the state of a headless session, to
`error` with the failure as its detail.

Each headless turn ends once, with a typed end from `@atcx/contract`: `result`, with the turn's
usage, or `failed`, with one of these reasons:

- `agent_error`: the agent reported an error, its result has no structured output that matches the
  session's `outputSchema`, or the turn's command failed to start on its host;
- `usage_limit`: the account reached its usage limit, even when the agent then exited with no
  result;
- `no_result`: the turn's process exited with status 0 and wrote no result;
- `stopped`: a stop or a kill ended the turn;
- `process_lost`: the turn never finished in a live process. The turn's process exited with another
  status or a signal and wrote no result; the daemon stopped while the turn ran or waited in the
  queue; the daemon could not start the turn, such as for a session that had exited; or the turn's
  line never reached the terminal.

The daemon numbers a session's turns from 1, in the order they arrive, and stores each turn in the
`turns` table. A submit to a headless session while a turn runs queues its own turn, and the queued
turns run one at a time, in order. A stop or a kill ends the running turn and every queued one
`failed` with `stopped`. The daemon numbers a terminal session's turns the same way when its adapter
reports turns, as Claude Code's does. A submit stores its turn before it types the line, the agent's
prompt hook starts the turn, and the agent's stop or failure hook ends it.

Each turn ends once. The daemon keeps the reader's first end and records it when the turn's process
exits, so the turn's duration runs from its start to that exit. It logs and ignores any reading the
process reports after that first end. The store writes the turn's end, its trail event and a
`turn.ended` event in one transaction, and writes nothing for a second end of the same turn. When
the daemon dies before that transaction commits, or the transaction fails, the turn stays
unfinished, so the next restore ends it `failed` with `process_lost`. A keyed submit stores its
turn's number with the key, in the same write that queues the turn, so a resend under the key
answers that turn and queues no second one. A resumed agent session reports usage totals that cover
its earlier turns, so the daemon keeps the totals of the session's last result in its fleet row, and
the adapter's turn reader subtracts them from the next result. After a conversation reset, such as
`/clear`, the totals start again from zero, even when the turn ends with no result, so the reader
subtracts nothing from the next result.
