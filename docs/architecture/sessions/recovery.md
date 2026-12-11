# Session recovery

The daemon saves a fleet so a replacement can recover sessions after a restart or a crash. A fleet
entry records what the daemon should bring back, so a process exit can change the live listing
without changing what the next daemon recovers. The replacement can list a session before it can
give the session a terminal. When the execution provider still has the process, the daemon can
reattach to it. Otherwise, the provider can start a process that resumes the saved agent session.

```mermaid
flowchart TD
    A["Saved fleet"] --> B["Session listing"]
    B --> C{"Eligible for terminal recovery?"}
    C -->|No| D["Listed without a terminal"]
    C -->|Yes| E["Execution provider"]
    E -->|Process kept| F["Reattach to the process"]
    E -->|Process to start| G["Resume the agent session"]
    E -->|Refused| D
```

A fleet entry is the daemon's durable record for an atc session. The atc session ID identifies the
row and the session that clients address. The agent session ID identifies the conversation the agent
can resume. The execution provider runs or reconnects to the process on the bound
[execution target](../execution/targets.md).

[Turns](./turns.md) covers how work starts again in a headless session.
[Terminal attachment](./terminal-attachment.md) covers how a client gets a screen once the daemon
has a terminal.

## The saved fleet

The daemon stores fleet entries and their ownership in SQLite. It saves explicit stops and recorded
suspensions so recovery can list those sessions without queuing their terminals. An unexpected
terminal exit changes the in-memory session and leaves the fleet entry alone at that point, so the
next daemon can still try to recover it. A fleet entry can exist before the agent has reported its
session ID. Keep those rows so the replacement can account for the session even when it has nothing
to resume.

Merge fleet writes into the stored fleet. A spawn or rename can save the live registry before
restore has loaded the rest of the fleet, so replacing the whole stored fleet would erase sessions
that were still recoverable. The store checks ownership of rows supplied for writing in the
transaction, and the daemon maps a stale write to `stale_epoch`. The store matches rows for
replacement by agent session ID. When matching a live row, it also compares the target ID and
identity because another target may still run the process.

## Daemon replacement

The daemon holds a lock for its state directory and refuses a second daemon with `daemon_locked` if
that daemon cannot acquire the lock in time. On orderly shutdown it closes client connections and
detaches its session handles without issuing session stops. The local terminal provider requests a
kill on detach. Remote providers can leave their processes running. The daemon closes the store
before releasing the lock.

`atc daemon restart` delegates a live restart to a detached worker. When the daemon is the detected
systemd unit's main process, the worker runs in a separate unit so the service manager can stop the
daemon's whole unit without stopping the worker. A restart issued from a hosted session can
therefore finish after that session dies. A second worker can join the restart in progress and
report its result.

The systemd unit controls how a managed daemon starts. For a standalone daemon, the worker carries
forward a filtered launch environment, the working directory and listener flags when it can read
them. An invalid listener and token file pairing or an unreadable token file leaves the old
standalone daemon running. The worker requires a different live PID and a successful handshake
before checking the fleet. For a standalone daemon it also checks the build, because another client
can start a daemon first.

## Session registration and revival

At boot, the daemon starts restore if `restoreFleetOnRestart` is enabled and it can load saved
entries. The daemon also accepts `fleet.restore` from its owner and returns `unauthorized` to scoped
callers. Both entry points share the same restore in progress. The reply counts entries registered
or taken up again in the current pass, so it can arrive with terminals still pending or refused.

Restore registers rows under their saved atc IDs, with top-level sessions ahead of their children.
It reuses a listed session when retrying its terminal, and skips a live session that already
satisfies the entry. It lists saved exits and sessions with no agent session ID without queuing them
for terminal recovery. When it registers a session, it submits `process_lost` ends for its stored
unfinished turns without replaying their prompts. The store records each turn's end and its
`turn.ended` event in one transaction, so the next restart cannot emit that end again. A saved
headless session waits for its next turn, and a headless turn that starts while terminal recovery is
queued takes precedence over that recovery.

Resolve the target binding during registration, before terminal revival. The launch passes the
session's saved terminal options to the current adapter for its agent. A legacy row without a target
uses local. The daemon upgrades an unversioned remote binding when the provider confirms the
existing host, so a missing host cannot establish that binding by being created. Preserve the launch
checks on the recovery path. Missing or changed targets, missing adapters, agents without terminal
support, invalid plugin directories and [credential refusals](../access/runtime-credentials.md) can
leave a row listed without a terminal. A refusal on one row leaves the rest eligible to recover.

The user can request a terminal for a listed session through `session.adopt`. The request checks
that the session can resume and returns `session_dead` when that check fails. It waits for any
headless run to stop before using the same terminal revival path, because the new terminal uses the
same agent session. If the session ceases to qualify for adoption, the request can return
`no_such_session`.

When a provider confirms that it kept the process, restore can recover the last recorded state, such
as working or blocked, if a fresh agent report has yet to replace it. A fresh process resumes the
conversation without a prompt.

Keep the local and remote boot queues independent once registration finishes. Once a queued attempt
has a terminal, wait for a start, confirmed reattachment, launch failure or the boot wait limit
before the next attempt. The limit releases the queue and a start can still arrive later. Restore
retries adoption refusals with `host_unavailable` or `broker_not_ready` for a limited number of
rounds. Recheck eligibility after preparing the host so a retry respects a stop and leaves a started
headless turn in control.

## The restart report

The restart worker reads the old fleet before the stop, through the daemon when possible and from
the store as a fallback. It then asks the replacement to restore and checks the session listing
against those saved atc IDs. The report counts a saved exited row once it is listed. For a row saved
as non-exited, the report requires `alive` and `pty` mode in the listing, so an intentionally
headless session can appear as a failure. If the pre-stop read fails, the worker checks the rows the
replacement reports as stored and cannot account for rows missing from that baseline. Keep this
check separate from the restore count so registration alone cannot pass it.
