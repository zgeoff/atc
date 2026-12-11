# Events

Everything the fleet does becomes an event: a session added, a state change, an attach, a note, a
message status change, a permission prompt. The daemon builds each event as one JSON object, the
same object for every consumer, and it keeps the events that a caller needs to catch up on in an
event trail in `atc.db`. Live events serve a client that is connected now; the trail serves a client
that was not.

[The protocol](./protocol.md#events) covers how events reach a client connection, and the
[events guide](../../guides/events.md) covers consuming them from a shell.

## Consumers

One broadcast reaches three kinds of consumer:

- **Client connections** receive every broadcast event within their principal's reach, and output
  and inbox events only for what they attached or tapped.
- **The events socket** streams every broadcast event to any local subscriber.
- **User hooks** run the owner's configured commands with the event's line on stdin.

A session's terminal output never reaches the events socket or a hook, because it is screen bytes
for an attached client, not fleet state.

## The event trail

The trail holds these groups of events, oldest first:

- **Hook events**, as the adapter normalized them: a start, a submitted prompt, a pending input, a
  finished turn and an end. Heartbeats and hook events the adapter leaves unclassified are stored
  for the session's last activity time and left out of every read.
- **Turn ends**: one `turn.ended` event for each turn, with the turn's number and its end, `result`
  or `failed`, in the same write as the turn's end.
- **Message status changes**: queued, delivered, answered and unanswered, each with its message id.
  An answered event keeps the whole answer beside its preview, so a reader of the trail gets the
  answer without a message read.
- **Notes**, each with its label and its text up to a cap, kept once under the id the session helper
  gave it, so a resent note lands once.
- **Daemon restarts**, each with the restart's whole result record. A restart belongs to no session,
  so only a read of the whole fleet with no principal returns it: a principal's read and a read
  narrowed to one session leave it out, as the live event never reaches a principal connection.

The daemon writes a message, note or restart event to the trail before it broadcasts it, so a client
that reads the trail when the broadcast arrives finds the event there.

The daemon prunes the trail when it starts and then on a timer, so `atc.db` stops growing on a
daemon that runs for months. Each sweep drops every event older than the retention window, and every
heartbeat or unclassified hook event at any age, because a reader needs only the newest of those.
The one exception is the newest row under each atc session id and under each agent session id,
whatever its kind: the sweep keeps it, so a session's last activity time and its place in the
restore order survive. Past the retention window, the sweep keeps that row only while a fleet entry
holds the session. The trail never reuses a row id, so a cursor that points at a dropped event still
reads every later event, and a note read for a dropped note finds nothing.

A caller reads the trail from a cursor, an opaque string it passes back and never builds. A read
without a cursor returns the newest events. A read with `from: 'start'` returns the oldest event the
trail holds after its last sweep, and the cursor it returns continues the read. A daemon that takes
`from` lists `events.start` in its hello reply. A read can hold open until an event arrives or a
wait ends, and it returns whether more events lie past the page, so a caller drains a backlog by
reading again at once and waits only when it is caught up. The daemon records which wake it last saw
before it queries, so an event that lands between the query and the wait still ends the wait.

A read can narrow to one session. The filter matches the rows under that atc session id and, for a
live session, the rows under its agent session id, because rows written under another atc session
for the same agent session stay part of its history. Cursors are positions in the whole trail, so a
narrowed read and a full read take each other's cursors.

Three other reads follow the same cursor rules. A session's transcript read returns a Claude Code
transcript as user and assistant rows, a page at a time, and a cursor from an earlier transcript
file, such as one from before `/clear`, restarts at the top of the current file. Grok and Codex have
no summary transcript reader. A note read takes a note event's cursor and returns the note's whole
text, and an answer read takes an answered event's cursor and returns the whole answer. An answered
event from before the trail kept whole answers holds only its preview, and the answer read returns
that preview marked incomplete.

### Full transcripts and the session export

A caller with the `transcript` scope reads a session's log whole with `session.readFull`. Its rows
hold every part in order as text, thinking, a tool use with its whole input, or a tool result, and
they name the thread that wrote them: `main`, or the id of a subagent, whose log comes in the same
read. A part too long for one response is cut and the row says `truncated`, and a log line over 1
MiB comes back as an `omitted` part that names its size, so a read skips nothing silently. When
Claude keeps only a preview of a large tool result in the log and the whole result in a file of the
session, the row holds the whole result, cut to fit the row. A Codex log that Codex has compressed
to `.jsonl.zst` is not read: its rows come back as one `omitted` part that names the compressed
size.

The cursor holds a position in each log file and no path, and is bound to the session and the
caller. It tracks at most 10,000 log files, and when a session has more, the first page says in an
`omitted` part how many bytes the rest hold. A log that ends in a line the agent is still writing
gives that line to the first page after the agent finishes it. Claude sessions and Codex sessions
have it. The daemon returns an empty page for a session that has no log id yet, and answers
`unsupported` for an agent with no log files and no store.

A `pi` session has no log files. The daemon reads its rows from the session's store, and the cursor
counts the rows already read. A row holds an answer that a lost turn cut off, marked `truncated`,
and when the request's next try finished, that try's answer follows it. See
[the pi agent](../agents/pi.md#the-transcript).

`session.export` returns the session's raw log files as one `tar.gz`, in chunks that stay under the
protocol's line limit once base64 encodes them, each with its offset, the archive's whole size and
the cursor of the next chunk. The first call takes the archive, so a session that keeps writing
changes nothing in it, and each later call reads the same archive.

The daemon finds the files from its own record of the agent and the one session id it stored. For
Claude, that is the id atc launched or resumed, and atc drops any configured flag that would pick or
fork another conversation. A Claude launch that opens Claude's own session picker gets an id from
atc too, and Claude forks the conversation the owner picks into that id. For Codex, whose id atc
does not choose, it is the id of the session's first report, from a hook or from a headless turn's
own stream, unless another session holds that id. No later report sets or changes it, so a refused
first report leaves the session with no log. The daemon records in the fleet row that it took the
first report, so this rule holds across a daemon restart.

The daemon never takes a path from a hook or a guest: a remote session's logs are read only from the
folder atc made for the agent there. It lists only regular files, never a link or a file with a
second hard link, below a folder it checked on the host. For Claude the archive holds the session's
log and its subagent logs and tool results, and for Codex the session's log, whether it is live,
archived or compressed to `.zst`. Only a log file or a tool result file is allowed, so it holds no
credential, config, settings, plugin or scratch file. A session with no stored id fails the export
with `unsupported_operation` and `problem` `no_log`.

An export is bounded. Logs past the size limit, or an archive of them past the same limit, fail with
`unsupported_operation` and `problem` `export_too_large`, which names the size. A caller builds a
few exports at once and gets `export_busy` past that, and the archives the daemon holds in total
have a size limit, past which a new one fails with `export_storage_full`. A caller holds one archive
per session, and a new first call replaces it once the new archive is stored, so a call that fails
leaves the earlier archive readable. The daemon deletes an archive that no one has read for a while,
and drops the archives of an earlier daemon when it starts. The code owns each value.

## The events socket

The events socket streams the broadcast events with no handshake, no version negotiation and no
requests, and the daemon ignores anything a subscriber writes to it. Every line carries the protocol
version, and the envelope rule that unknown fields are ignored is the whole compatibility contract,
so a subscriber written against one atc version keeps working across upgrades that the strict client
handshake would refuse. A process inside a local session reads it as well, since the socket takes no
action that the daemon binds to a caller
([session record](../execution/session-record.md#who-may-change-the-record)).

On connect, the daemon sends the current fleet as one added event per session, then live events
behind it, so a subscriber learns what exists without speaking the client protocol. Each subscriber
has a bounded queue, and the daemon disconnects a subscriber that overflows it. A reconnect gets a
fresh snapshot instead of the backlog it missed.

## User hooks

The config's `hooks` map runs a shell command for each event it lists, with the event's line on
stdin. Hooks are observational and fire-and-forget: the daemon never waits on one, logs a failure
and ignores it, and kills a run that outlives its timeout, so a broken hook can neither gate an
event nor slow an attach. A hook can narrow itself to sessions under one directory. The daemon
matches that filter against the session as it was when the event fired, so a filtered hook still
fires for the removal of a matching session, and an event that carries no session skips every
filtered hook.
