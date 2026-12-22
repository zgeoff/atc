# Transcripts

When you request a transcript, name the atc session. For a summary, the daemon reads the latest path
it accepted from an adapter. For a full read, the daemon uses the conversation it bound to the
session. When you export the session's log files, the daemon copies them so you can retrieve the
same archive across requests while the agent keeps writing.

```mermaid
flowchart LR
    Caller --> Daemon
    Daemon -->|Summary by reported path| Summary[Reported log]
    Daemon -->|Full read or first export by log identity| Logs[Agent logs on execution host]
    Logs -->|Export| Archive[Archive on daemon host]
    Daemon -->|Export continuation| Archive
```

The log identity is the agent's conversation ID that the daemon uses to find files for full reads
and exports. The execution host is the machine or guest on which the daemon runs the agent. A cursor
is the position the daemon returns for the next request.

See [Agent integration](./agent-integration.md) for how reports reach the daemon. See
[Execution targets](../execution/targets.md) for how the daemon checks that it can still run
commands on a session's host. See [Request authority](../access/request-authority.md) for how to get
access to the session.

## Log binding

Keep the reported path and the log identity separate. The daemon updates the summary path from
accepted adapter reports, so a summary can follow a conversation change inside a running terminal.
When the daemon spawns a session with an adapter that takes a session ID, it binds the launch ID or
explicit resume ID. The agent can report a change to its active conversation. The daemon keeps full
reads and exports bound to the original conversation.

If a session can report its own log identity, consider only the first ID it reports from a hook or
headless turn stream. The daemon records that it received the first report and starts saving that
record before checking live sessions and stored fleet records for another session with the same ID.
Check for a competing binding again after the store responds so two sessions on the same daemon
cannot claim the same ID. Leave the session unbound if another session holds the ID or the lookup
fails. The daemon restores the saved summary path, log identity and whether it received the first
report.

A bound log goes to every named principal and every session with atc access that the session
descends from, and to the session itself when it has atc access. When there is such a reader, the
daemon binds a conversation only if it began empty in the session, or if all of them already read
its log through another session on the target. An agent can resume or fork any conversation on its
host, so the one a session is on proves nothing about who may read it. When a spawn names the
conversation to resume, the daemon doesn't count the new session's own access, because the caller
chose both. The adapter passes on whether the agent began the conversation, and the daemon treats a
report that doesn't say so as an older one.

## Log discovery on the execution host

Use the session's bound target and the adapter's log rules for full reads of log files and new
exports. Check the target binding and whether the daemon can run commands there before looking for
files, even after the session has finished. On a guest, use the session layout to find Claude's log
home and check that Codex's recorded home matches the home in the layout. That keeps an agent report
from choosing the log home for a full read or export.

Use the adapter's rules to find the search directory, match file names to the bound ID and identify
which files belong to the session alongside the main log. Pick the largest matching main log and
break ties in a stable order by name to resolve matching copies consistently. Check files when you
list them and again when you open them because a path can change between checks. Accept only safe
relative names under the agent home and regular files without additional hard links. Allow a symlink
for the home itself. Require directories beneath the home to resolve to their expected location and
exclude linked files.

Read conversation rows from Claude's subagent files. Fill in a tool-result preview only when the
same listing contains the permitted file. Keep the preview if the file is missing. Export the raw
bytes of the selected files and preserve their relative names. Use the Codex main log even when the
selected copy is archived or compressed.

## Transcript pages

Use `session.read` for adapters with a summary parser. The daemon checks the target before reading
the recorded path through a remote provider. The daemon opens the recorded path locally when it
finds no remote provider. The summary cursor contains that path and a byte offset. Restart the read
if the path changes or the file is shorter than the offset. Use the cursor to find the position in
the file the daemon chose. Never use the cursor's path to select a file.

In the file reader for `session.readFull`, read the main log first, then the subagent logs. Preserve
the order of rows within each thread. Keep a byte offset per log so reading one thread leaves the
others' positions intact. If a log shrinks past its offset, read that log from the start. In a full
read, mark `.zst` logs and oversized lines as omitted. On the first page, the daemon can mark logs
beyond the cursor's tracking limit as omitted.

In both file readers, defer an unfinished trailing line that fits in a read window. In the full
reader, keep the starting offset even for a longer unfinished line so you can report the omission
when the line is complete. After the first row, stop before adding a row that would exceed the page
budget. Mark rows you truncate in a full read. A file reader can return `more` when it hits the row
limit exactly at the end, so a continuation can return an empty page. Keep the returned cursor to
read rows appended later.

## Export snapshots

In `session.export`, use each file's byte count from the listing so later appends stay out of the
archive. Fail the export if you cannot read the listed bytes of a file. After the daemon builds the
gzip-compressed tar archive, it serves base64 chunks from that copy until the cursor is null. To
continue an export, require the daemon's snapshot and access to the session. The daemon can serve
the next chunk while the execution host is unavailable.

The daemon rejects exports that exceed limits on bytes read, archive size, concurrent builds per
caller or total retained snapshot size. Accept finished archives one at a time so concurrent builds
cannot both use the same space. Keep one snapshot per caller and session after a successful
replacement. If the replacement exceeds the storage quota and the earlier snapshot is still valid,
keep the earlier snapshot readable. The daemon expires snapshots based on when the caller last read
them and frees their space when it removes them.

## Access to transcript data

`atc_transcript_read` sends summary requests to `session.read` and full requests to
`session.readFull`. `atc_session_export` uses `session.export`. For fleet calls and session grants,
require `read` for summaries. Require `transcript` for full reads and exports because the log can
contain whatever the agent read or printed. For named principals, apply the
[transcript access rule](../access/request-authority.md#daemon-connection-and-target-grants). Check
session access before reading and again before returning data. The fleet router can withhold a
result when the token loses its scope during the call. The gateway routes by atc session ID and
passes transcript rows, archive data and cursors through unchanged.

The daemon signs full-read and export cursors for one operation, session, caller and daemon run. The
full-read cursor stores offsets under hashed log names. The export cursor stores a position in one
retained archive. Check access again on continuation calls. A valid signature proves where to
resume, and access can change after the daemon issues the cursor.

The daemon reports a failed session lookup as `no_such_session` and a missing reader or missing log
rules as `unsupported`. A supported read can return an empty page while the log is missing. If a new
export has log rules but no log, return `unsupported_operation` with `no_log`. Use the same error
code with a different problem when an export exceeds a size or capacity limit. Return `bad_args` for
an invalid cursor, including one for an expired or replaced archive. Keep raw host errors out of
full-read and export replies.
