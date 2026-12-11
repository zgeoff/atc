# Agent integration

atc learns what an agent is doing from the agent's own hooks: each hook runs a short atc helper that
sends the event to the daemon's reporter socket. How the hooks get into the agent differs per agent,
under one rule: atc never writes hooks into an agent's own config. Claude Code takes everything but
folder trust per invocation, through files atc writes and passes on the command line. Grok and Codex
take hooks only from their own config, so atc prints the hook file and the owner installs it once.
atc writes into an agent's config in these cases:

- A Codex session that signs in through impd's broker gets a Codex home of its own, and atc writes
  the hooks there ([Grok and Codex](#grok-and-codex)).
- A local Claude Code launch that opts into clone trust adds one folder-trust entry to the owner's
  Claude Code config ([Claude Code](#claude-code)).
- Every local Claude Code launch adds a folder-trust entry for the session's own scratch folder to
  that config, or to the `.claude.json` in the `CLAUDE_CONFIG_DIR` that a gateway entry sets
  ([Claude Code](#claude-code)).

[Adapters](./adapters.md) covers the adapter each agent runs through, and
[messages](../protocol/messages.md) covers the inbox the `atc-bridge` mod serves.

## Status reports

An agent can also tell atc what it is doing by writing the
[Program Status Protocol](https://superlogical.com/rex/docs/build/program-status) to its terminal: a
report is `OSC 7501 ; key=value:key=value ST`, with the keys `state`, `id`, `kind`, `progress`,
`app`, `title` and `msg`. `title` and `msg` are base64 UTF-8. The daemon reads the reports in each
session's output, whether or not a client is attached.

- A program sends `OSC 7501 ; ? ST` to ask whether its terminal takes reports. The daemon answers
  with the same sequence at once, ended with ST, before any client answers the other queries of the
  chunk.
- Each report replaces the record with the same `id`, whole. A report with no `id` is the root
  record, the agent itself. The daemon keeps up to 256 records for a session and drops the one
  updated longest ago past that. A `clear` removes the record and every record under it, and a clear
  with no `id`, or a full terminal reset, removes all of them.
- The daemon refuses a whole report whose `id`, `app`, key, `title` or `msg` breaks a limit, whose
  text does not decode, or whose text holds a control character. It drops invisible formatting
  characters from the text it keeps.
- The root record sets the session's [state](../daemon/sessions.md#state), `kind`, `progress` and
  last message. The session's other records are child records. A client reads them in the
  `statusRecords` of the session's descriptor, and each change to them is a `SessionState` event.
- A session whose agent has sent a valid report is a reporting session. From then on its reports set
  its state, and its hooks and the screen leave the state alone.
- When the agent's process ends, the daemon drops the records still in `working` or `blocked`, since
  no process is left to finish them. A `done`, `error` or `idle` record stays. A `working` or
  `blocked` session that loses its root record, through a clear or the record limit, becomes `idle`.

atc never passes a session's report on to the user's terminal. The TUI reports the fleet to the
user's terminal with records of its own, as [the compositor](../tui/compositor.md#status-reports)
describes.

## Session helpers

The hooks run `atc hook-report`, which sends the hook's JSON to the reporter socket of the session's
daemon. The helper always exits 0 and drops the report when no daemon answers, because a broken
reporter must never break the session it reports on. Each hook command carries the agent id of the
session's entry. A harness nested inside a session inherits the session's environment but not its
command line, so the daemon drops a report whose agent id differs from the session's, and a nested
agent never reports as the session it runs in. A nested run of the session's own agent carries the
same agent id, so the helper sends nothing for a hook whose process a Codex tool started, marked by
the thread variable Codex sets on each tool process. atc strips that variable from every session it
starts, so a session's own hooks never carry it. Without this, a nested `codex exec` would report a
session start, and the Codex adapter would follow the nested thread and read every later hook of the
session's own thread as a heartbeat ([Codex on an App Server](#codex-on-an-app-server)).

The agent's start report carries its agent session id, which is what makes a session restorable
before the owner has typed anything ([fleet and restore](../daemon/fleet-and-restore.md)).

## Session telemetry

atc adds the resource attribute `atc.session.id`, set to the atc session id, to
`OTEL_RESOURCE_ATTRIBUTES` in the environment of every agent it starts: a local or guest launch, a
resume, a headless turn and a Codex App Server. Claude Code and Codex copy that variable onto the
resource of every log and metric record they export, a Codex side conversation's records included.
To join all of a session's records, join them on the atc session id that the spawn returns. The
agents' own ids can't join them, because Claude Code's `session.id` changes on `/clear`, and a Codex
side conversation, such as `codex-auto-review`, exports under its own `conversation.id`.

atc turns an agent's log exporter on only for a session on an imp target that reaches an auth
profile with `telemetry`, as
[profile telemetry](../../guides/configuration/brokered-credentials.md#profile-telemetry) describes.
In every other session, the agent's own configuration decides whether it exports.

atc appends the attribute to the value the agent inherits, and never replaces that value. The
inherited value is the one the launch plan sets, else, for a local launch, the daemon's own. A guest
takes nothing from the daemon's environment, so a guest agent's value holds only the session
attribute. An inherited `atc.session.id`, such as a daemon started inside another session carries,
gives way to the session's own.

Claude Code passes no `OTEL_*` variable to the processes its tools start. A second SessionStart hook
in the generated settings file writes a line to the file that `CLAUDE_ENV_FILE` names, which Claude
Code runs before each Bash command. The line appends `atc.session.id=$ATC_SESSION_ID` to the shell's
own value, so a tool such as `codex exec` exports the attribute.

atc writes a Claude Code entry's `env` and its settings `env` block into the generated settings
file. A settings `env` value probably outranks the process environment, so an entry that sets
`OTEL_RESOURCE_ATTRIBUTES` there drops the session attribute, and an entry holds no per-session id
to add by hand. Set the variable in the daemon's environment, where atc appends to it.

## Claude Code

Every Claude Code session starts with files atc wrote for it:

- **A generated settings file**, passed with `--settings`, holds the atc hooks for start, end,
  prompt submit, notification, stop and stop failure, and a statusline reporter. Hooks that an
  entry's extra session settings add run after atc's own, alongside the reporter.
- **The `atc-bridge` mod**, passed with `--plugin-dir`, connects the session to its inbox and gives
  the model a `note` tool and an `answer` tool.
- **A scratch folder of its own**, passed as an added directory and as `TMPDIR`, so a session's
  temporary files never land in another session's.

Claude Code runs none of these hooks before its start, so the daemon reads the screen of a session
that has not started yet for a dialog that waits on the owner
([waits before the agent starts](../daemon/sessions.md#waits-before-the-agent-starts)).

The statusline reporter runs the owner's own configured statusline and prints only its output, or
nothing when the owner has none. The command runs in a process group of its own, and after a short
timeout the reporter kills the whole group and prints what the command wrote by then, so a child the
command left running never holds the reporter open. It adds no atc text, because the TUI draws the
[fleet bar](../tui/fleet-bar.md) itself. Each render also sends its input to the daemon as a
heartbeat, a second path for capturing the agent session id.

Session names come from Claude Code's transcript: a title the owner set with `/rename`, else the
summary Claude Code wrote.

A session that signs in through impd's broker on an imp gets a Claude Code config folder of its own
in its guest folder, seeded with the onboarding state and trust marks a fresh folder would otherwise
prompt for. The folder also holds a sign-in file whose access token is the broker placeholder.
Claude Code removes its credential variables from the environment of every tool it runs, so a Claude
Code CLI that a tool starts finds its sign-in only in that file. A stock Claude Code session there
also takes an allow-listed copy of the daemon host's own Claude Code config at each launch, which
atc reads and never writes. atc writes folder-trust entries into a Claude Code config, under Claude
Code's own lock, since Claude Code takes trust no other way:

- A local launch that opts into clone trust adds one folder-trust entry for its verified clone to
  the owner's Claude Code config.
- Every local launch adds one folder-trust entry for the session's scratch folder, the exact path
  atc passes with `--add-dir`, because Claude Code 2.1.328 asks for trust on each such folder. The
  entry stays for the session's life, including restarts. A gateway entry whose `env` sets
  `CLAUDE_CONFIG_DIR` gets the entry in that folder's `.claude.json`.
- A session on an imp that signs in through impd's broker gets the scratch folder's entry in its own
  seeded config.

## The atc-bridge mod

The mod is a Claude Code plugin of function hooks. Its source lives in the repo's `mods/` folder,
and the build embeds it in atc, so a compiled binary can write it out. The daemon writes the mod
into its state directory with the atc command it should run rendered in, and rewrites only a file
whose content changed, because a changed file loads the mod again in every running session. A
headless turn gets the same mod through `--plugin-dir`. Outside atc, with no atc session id in its
environment, the mod does nothing.

At session start, the mod starts `atc tap` for the session. The mod starts the tap again after it
fails or cannot start, waiting longer after each failure, and stops only when the tap exits with
status 0, which it does once atc closes the session's inbox. The mod hands each message to the model
inside an `<atc-message>` envelope, as a new turn when the session is idle and inside the running
turn otherwise. The envelope holds the message id, the sender's name and the sender's kind, plus the
session id when the sender is a session ([messages](../protocol/messages.md#who-a-message-is-from)).
A tap line without a kind gets an envelope with the name alone.

The mod adds a section to the system prompt that explains the envelope, so the model treats a
relayed message as one from another tool rather than the owner's own words. The same section
instructs the model to answer each message with the `answer` tool, because the final reply of a turn
is meant for the person at the terminal. The mod reports an `answer` call at once, as the answer to
that one message. When a turn that carried messages ends with a reply, the mod reports every message
the turn carried that has no answer as answered with that reply and the turn's id, in one call. The
mod reports a turn that ends without a reply as unanswered for those messages, with the cause
([messages](../protocol/messages.md#answers)).

The mod's tap also asks for answer notices, and the mod hands each one to the model in an
`<atc-answer>` envelope that holds the outcome of a message the session sent. The model learns from
the system prompt section that a notice needs no reply, and the mod never reports an answer for one
([delivering answers](../protocol/messages.md#delivering-answers)).

The `note` tool sends progress mid-turn, labelled `progress`, `blocked` or `decision`, and never
answers a message. The `answer` tool takes the id of a message the running turn carries and the text
of its answer, and refuses a message that already has one. CI validates and tests the mod against
the one Claude Code version that `scripts/run-bridge-checks.sh` pins, because the mods API can
change between versions.

### When the mod is left off

Claude Code gives each mod a time limit to load, the load limit, and leaves off a mod that misses
it. A left-off mod has no `note` or `answer` tools, and its tap ends. The mod has missed the limit
at launch on a cloud imp. Claude Code also loads every mod again when it replaces the worker thread
that runs them all, which it does when the thread misses its heartbeat while no mod hook runs, as
when the machine stalls.

Short of a worker replacement, Claude Code loads a left-off mod again only after the bytes of one of
its files change in a `--plugin-dir` folder. A write of the same bytes, or a change to the
modification time alone, loads nothing. Claude Code applies the change at once while the
SessionStart hooks run, and only at the end of the turn during a turn. It runs those hooks after
every mod has loaded or been left off, and starts the first turn after they end.

A local session runs the one copy of the mod in the daemon's state directory, so a change there
would load the mod again in every local session, and the daemon leaves it alone. A remote session
runs a copy in a folder of its own on its imp ([the imp provider](../execution/imp-provider.md)).
The daemon changes that copy to bring the mod back in that one session: each write puts a comment
line with the time of the write into `hooks/atc-cli.ts`, so the bytes differ from the copy the
session runs.

The daemon makes the first such write before the first turn, while the SessionStart hook still runs.
The hook helper sends the start report over its own connection to the daemon's reporter socket, then
waits for the daemon to close that connection. The daemon closes it once the session's tap attaches.
When the start wait, a time longer than the load limit, ends with no tap attached, the daemon writes
the session's copy of the mod, then closes the connection, and Claude Code loads the mod before the
first turn. The hook's timeout is longer than the start wait, so Claude Code never ends the hook
first. A tap that is missing for another reason, such as a failed `atc tap`, costs a working mod
only one more load.

After that write, and whenever a remote session's tap ends, the daemon waits for a tap again. The
first of these waits has a fixed length, and each one that ends with no tap attached doubles the
next, up to a fixed maximum. At the end of each such wait, the daemon writes the session's copy of
the mod again and adds an entry to the session's events. The writes go on, because the mod can miss
its load limit or its heartbeat again before the tap starts. They stop when a tap attaches or the
agent process ends. When the session's imp is asleep at the end of a wait, the daemon writes once
the imp wakes.

## Grok and Codex

Grok takes its hooks from a file in its own hooks folder, which `atc grok-hooks` prints. The
reporter translates Grok's envelopes into the same reports, and the adapter filters a stale prompt
report and treats Grok's idle prompt as a finished turn. atc appends `--no-leader` to every Grok
spawn, so the hosted TUI never takes atc's leader key. Grok session names come from its session
summary.

Codex takes its hooks from entries in its own hooks file, which `atc codex-hooks` prints, and runs
them only after the owner trusts them once in the Codex TUI. A Codex session that signs in through
impd's broker on an imp instead gets a Codex home of its own in its guest folder, with a sign-in
file that holds no credential and the hook entries, which it runs without the trust step. A headless
turn there seeds that home the same way before it starts. Each headless Codex turn runs under the
session's own Codex home, in its session folder. That home links the sign-in, config, profiles,
instructions, rules and thread store of the owner's Codex home, which is the folder that
`CODEX_HOME` names in the turn's environment, or else `~/.codex` on the host. Its `skills` folder is
its own, and links the session's skills, then each of the owner's that no session skill shadows.
Codex writes the turn's thread through the link into the owner's thread store, so a later turn or a
terminal resumes the same thread, and the daemon reads the session's logs where it reads a
terminal's. Before the turn makes the links, it creates the owner's thread store and skills folders
when they are missing, as Codex does on its first run. Codex session names come from its session
index.

The daemon reads a session's name from the agent's home on the host the session runs on. For a
remote session, the daemon resolves that home on the host when the harness launches: the folder the
launch env or the host's own env names, or else the agent's folder under the host user's home. A
start that attaches to a process the host kept running keeps the home stored for it.

Grok and Codex have no summary transcript reader, so the daemon refuses a summary transcript read
for their sessions. A full read and an export work for Codex and Claude, because each adapter names
its session logs. For a full read of a `pi` session, the daemon reads the store it keeps for the
session; see [the pi agent](./pi.md#the-transcript). Grok names no session logs, so the daemon
answers `unsupported`. Grok has no message tap, nor does a Codex session without an App Server, so
the daemon refuses a message for them.

## Codex on an App Server

A Codex entry with an App Server takes messages through a bridge inside the daemon, in place of a
mod. Codex has no mod API, but its App Server lets two clients share one thread: the stock terminal,
started with `--remote`, and the daemon's bridge. Each local session runs an App Server of its own
on a Unix socket in the daemon's state folder, started with the session's environment. The server
runs the session's hooks and tools, so each one reports as its own session. The server is a child of
the daemon, so the daemon ends it with the session's process and with its own stop, and a start ends
any server that a crashed daemon left for the session.

The bridge starts the thread before the terminal starts. A terminal cannot join a thread that has no
rollout yet, and dynamic tools exist only on a new thread, so the bridge does both steps itself. It
starts the thread with the `atc.note` and `atc.answer` tools and developer instructions that explain
the `<atc-message>` envelope, on the model the spawn asked for, then injects one developer item,
which writes the rollout without a model turn. The thread id is the session's agent session id, so a
restored session resumes the same thread, and the tools and instructions come back with the rollout.

The terminal can move to another thread, as when a person starts a new conversation or resumes an
older one, and the bridge follows it so that a message reaches the conversation the terminal shows.
Codex reports a session start each time the terminal starts, resumes, clears, compacts, or forks a
thread, and the daemon hands the bridge the thread of each session start and of no other hook. A
turn of the old thread can still run after the move and end later, so its hooks report the old
thread. The Codex adapter keeps the thread of the latest session start, and reads a hook from any
other thread as a heartbeat alone, so the session's id, state, and bridge stay on the thread the
terminal shows. An approval that a turn of the old thread asks for therefore raises no attention,
because no later hook of that thread could clear the attention without overwriting the state of the
thread the terminal shows. The bridge drops its connection, so it sends nothing more to the old
thread, and the next connection resumes the new thread and recovers before it delivers. A message
that a turn of the old thread still carries becomes unanswered with the reason `thread_switched`,
because no turn of the new thread will carry it. A thread the terminal starts itself has no atc
tools or instructions, so a message there takes the turn's last reply as its answer.

The bridge sends each message with `turn/start`, which opens a turn on an idle thread and joins the
running turn otherwise. The request carries the message id as the client message id, and the bridge
acks the message once the server takes it. Each turn request holds the spawn's model, because a
message can arrive before the terminal applies that model to the thread. A server that turns a
message or a notice away as overloaded has taken nothing, so the item stays queued and the bridge
sends it again after a wait that doubles with each refusal. Later sends wait behind it, because the
daemon hands the bridge a newer message without waiting for the older one's ack. When the turn
completes, the turn's last reply answers every message the turn carried that `atc.answer` left
without an answer. An interrupted or failed turn leaves them unanswered. The bridge answers only its
own tool calls, so approvals stay with the terminal.

The App Server keeps no record of the client message ids it took, so a resent message runs twice. On
every connection, the bridge therefore recovers before it sends anything. It reads the thread's
stored turns and settles each queued or delivered message from the turn that holds its id. A queued
message that no turn holds stays queued, and a delivered one that no turn holds becomes unanswered
as never started. A failed read changes no message: the bridge drops the connection and tries again
later.

A send whose connection drops before its answer stays tied to the thread it went to, because the
terminal can move before the next connection recovers. The bridge keeps that tie in a file in the
session's own state folder until a recovery reads the thread, so a daemon restart in between keeps
it. Recovery then reads that thread's turns as well: a message that a turn of the old thread holds
settles there or becomes unanswered with the reason `thread_switched`, and only a message that the
old thread never took goes to the new one. A message stays off the new thread when the server finds
no readable history for the old thread, because the old thread may have taken it. Any other failed
read of the old thread fails the recovery, which changes no message. Notifications that arrive
during recovery wait until it ends, and the bridge's tap attaches only then, so a turn that
completes while the connection is set up cannot cause a resend.
