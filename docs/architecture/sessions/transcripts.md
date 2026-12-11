# Transcripts

The daemon resolves a transcript from the atc session the caller names. For a summary, the daemon
reads the latest path it accepted from an adapter. A full read uses the conversation the daemon
bound to that session, or the durable conversation the daemon stores for pi. An export takes a copy
of the session's log files so the user can retrieve the same archive across several requests while
the agent keeps writing.

```mermaid
flowchart LR
    Caller --> Daemon
    Daemon -->|Summary by reported path| Summary[Reported log]
    Daemon -->|Full read or first export by log identity| Logs[Agent logs on execution host]
    Daemon -->|Full read by atc session ID| Store[Pi conversation store]
    Logs -->|Export| Archive[Archive on daemon host]
    Daemon -->|Export continuation| Archive
```

The log identity is the agent's conversation ID that the daemon uses to find files for full reads
and exports. The execution host is the machine or guest on which the daemon runs the agent. A cursor
is the position the daemon returns for the next request.

[Agent integration](./agent-integration.md) covers how reports reach the daemon.
[Execution targets](../execution/targets.md) covers how the daemon checks that it can still run
commands on a session's host. [Request authority](../access/request-authority.md) covers how the
caller gets access to the session.

## Log binding

Keep the reported path and the log identity separate. The daemon updates the summary path from
accepted adapter reports, so a summary can follow a conversation change inside a running terminal.
At spawn, the daemon binds the launch ID or explicit resume ID for an adapter that takes a session
ID. Later reports can change the active agent conversation while full reads and exports stay bound
to the original conversation.

For a session eligible to report its own log identity, the first ID from a hook or headless turn
stream is the sole candidate. The daemon marks that report as taken and starts saving the mark
before checking live sessions and stored fleet records for another holder of the ID. It checks again
for a competing log binding after the store answers, so two reports to the same daemon cannot both
claim the same ID. A detected collision or a failed ownership lookup leaves the session unbound. The
daemon restores the saved summary path, log identity and first-report mark.

## Log discovery on the execution host

Resolve full reads of log files and new exports through the session's bound target and the adapter's
log rules. Before looking for those files, the daemon checks the target binding and its run
capability even after the session has finished. On a guest, Claude's log home comes from the session
layout, and Codex's recorded home must agree with the home that layout assigns it. This keeps an
agent report from choosing the log home for a full read or export.

The adapter defines where to search, how a file name matches the bound ID, and which files beside
the main log belong to the session. The daemon picks the largest matching main log, with a stable
name order for ties, so copies resolve consistently. Keep the file checks at both listing and open
time because a path can change between them. The reader accepts safe relative names under the agent
home and checks for regular files without additional hard links. The home itself can be a symlink.
Directories beneath it must resolve to their expected location, and linked files are excluded.

Claude's subagent files contribute conversation rows. Its permitted tool-result files can fill in a
preview when the file appears in the same listing, and the preview remains when the file is missing.
An export takes the selected files as raw bytes and preserves their relative names. Codex supplies a
main log, including when the selected copy is archived or compressed.

## Transcript pages

`session.read` gives the summary view for adapters with a summary parser. To read a recorded path
through a remote provider, the daemon checks the target first. The daemon opens a recorded path
locally when it finds no remote provider. The summary cursor names that path and a byte offset. A
changed path or a file shorter than the offset starts the read over. The cursor supplies a position
in the daemon's chosen file, so a path in the cursor cannot select a file.

When reading files, `session.readFull` reads the main log first and then the subagent logs,
preserving the order of rows within each thread. Keep a byte offset per log so reading one thread
leaves the others' positions intact. If a log shrinks past its offset, read that log from the start.
Full reads mark `.zst` logs and oversized lines as omitted and can mark logs beyond the cursor's
tracking limit as omitted on the first page. Pi reads the root conversation from the daemon's
durable store by atc session ID, even if the execution host is gone. The daemon checks that the pi
worker still owns the current turn before serving the worker's store calls. A pi cursor counts
returned rows in the stored conversation, so keep the order of previously returned rows stable as
the store adds entries.

Both file readers defer an unfinished trailing line that fits in a read window. The full reader
keeps the starting offset even for a longer unfinished line, so it can report the omission when the
line is complete. After the first row, the reader stops before adding a row that would exceed the
page budget. Full rows that need cutting carry a truncation mark. Pi uses that mark for an aborted
assistant answer, so a later attempt's answer can follow as a separate row. A file page can report
`more` when it hits its row limit exactly at the end, so a continuation can return an empty page.
Keep the returned cursor if the caller wants to read later appends. A pi page computes `more` from
the remaining rows.

## Export snapshots

`session.export` fixes the byte count of each file from the listing, so later appends stay out of
the archive. The daemon fails the export if it cannot read the listed bytes of a file. After the
daemon builds the gzip-compressed tar archive, it serves base64 chunks from that copy until the
cursor is null. A continuation needs the daemon's snapshot and access to the session. It can serve
the next chunk while the execution host is unavailable.

The daemon rejects exports that exceed limits on bytes read, archive size, concurrent builds per
caller or total retained snapshot size. It admits finished archives one at a time so concurrent
builds cannot both spend the same space. A successful replacement leaves one snapshot per caller and
session. A replacement that exceeds the storage quota leaves the earlier snapshot readable if it has
not expired. The daemon expires snapshots based on the last read and releases their space when it
sweeps them.

## Access to transcript data

`atc_transcript_read` sends summary requests to `session.read` and full requests to
`session.readFull`. `atc_session_export` uses `session.export`. For fleet calls and session grants,
the summary uses `read`, while full reads and exports require `transcript` because the log can carry
whatever the agent read or printed. When the daemon scopes a request to a named principal, it
restricts full reads and exports to sessions that principal spawned. It checks session access before
reading and again before returning data. The fleet router can withhold a result when the token loses
its scope during the call. The gateway routes by atc session ID and passes transcript rows, archive
data and cursors through unchanged.

The daemon signs full-read and export cursors for one operation, session, caller and daemon run. The
full cursor keeps offsets under hashed log names or a row count for pi. The export cursor points
into one retained archive. Keep authority checks on continuation calls because a valid signature
proves where to resume and access can change after the cursor was issued.

The daemon reports a failed session lookup as `no_such_session` and a missing reader or missing log
rules as `unsupported`. A supported read can return an empty page while the log is absent. A new
export with log rules but no log returns `unsupported_operation` with `no_log`. Size and capacity
refusals use the same error code with a different problem. Cursor validation returns `bad_args` for
invalid cursors, including one for an expired or replaced archive. Keep raw host errors out of
full-read and export replies.
