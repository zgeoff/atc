# Session recovery

The daemon saves the fleet so a replacement can recover sessions after a restart or a crash. The
replacement uses saved fleet entries to decide what to bring back. A process exit can change the
live listing while the replacement still has the same entries to recover from. The replacement can
list a session before it can give the session a terminal. When the execution provider still has the
process, the daemon can reattach to it. Otherwise, the provider can start a process that resumes the
saved agent session.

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

For how work starts again in a headless session, see [Turns](./turns.md). For how a client gets a
screen once the daemon has a terminal, see [Terminal attachment](./terminal-attachment.md).

## The saved fleet

The daemon stores fleet entries and their ownership in SQLite. It saves explicit stops and recorded
suspensions so recovery can list those sessions without queuing their terminals. A stop also holds
for a session with no running agent, such as one that crashed or one that waits for its terminal.
The daemon saves an agent exit with code 0 at once, so an agent that quit stays down. When an agent
crashes, the daemon updates the in-memory session. Leave the fleet entry as it is so the next daemon
can still try to recover the session. A later write of the whole fleet keeps that session
recoverable, along with any session whose target is missing.

The daemon tries a crashed session once. When an agent crashes within a minute of the restore that
started it, the daemon saves the session as exited and crashed, and later restores list it without a
terminal until a client adopts it. The daemon saves that crash only if it is still running a second
later, because systemd can signal the agents and the daemon together. Apart from these cases, the
daemon saves a session as exited only when the row was already saved as exited or has no agent
session to resume. A fleet entry can exist before the agent has reported its session ID. The
replacement then resumes the ID atc launched the agent under. Keep a row with neither ID so the
replacement can account for a session it cannot resume.

Merge fleet writes into the stored fleet. A spawn or rename can save the live registry before
restore has loaded the rest of the fleet, so replacing the whole stored fleet would erase sessions
that were still recoverable. The store checks ownership of rows supplied for writing in the
transaction, and the daemon maps a stale write to `stale_epoch`. The store matches rows for
replacement by agent session ID. When matching a live row, it also compares the target ID and
identity because another target may still run the process.

## Daemon replacement

```mermaid
flowchart LR
    Request["Restart request"] --> Worker["Detached worker"]
    Worker --> Preflight["Check replacement settings"]
    Preflight -->|Ready| Stop["Stop old daemon"]
    Stop --> Start["Start replacement"]
    Start --> Check["Verify replacement handshake"]
    Check --> Report["Request fleet restore and check the result"]
```

The daemon holds one lock for its state directory and one for its sockets, and refuses a second
daemon with `daemon_locked` if that daemon cannot acquire both in time. The state directory follows
the home directory and the sockets follow `XDG_RUNTIME_DIR`, so two daemons with different homes can
share a socket path. On orderly shutdown the daemon closes client connections and detaches its
session handles without issuing session stops. The local terminal provider requests a kill on
detach. Remote providers can leave their processes running. The daemon closes the store before
releasing the locks.

When the restart command detects a systemd unit whose main process is the daemon, the worker runs in
a separate unit so it can keep running when systemd stops the daemon's unit. The worker can finish a
restart after the session that requested it dies. A second worker can join the restart in progress
and report its result.

Use the systemd unit to control how a managed daemon starts. For a standalone daemon, the worker
carries forward a filtered launch environment, the working directory and listener flags when it can
read them. If the listener and token file are an invalid pair or the worker cannot read the token
file, the worker leaves the old standalone daemon running. The worker requires a different live PID
and a successful handshake before checking the fleet. For a standalone daemon it also checks the
build, because another client can start a daemon first.

## Session registration and revival

At boot, the daemon starts restore if `restoreFleetOnRestart` is enabled and it can load saved
entries. The daemon also accepts `fleet.restore` from its owner and returns `unauthorized` to scoped
callers. The daemon uses the same restore in progress for both entry points. The daemon counts
entries it registered or picked up again in the current restore, so it can reply while terminal
recovery is pending or after it has refused a terminal.

The daemon registers sessions under their saved atc IDs and registers top-level sessions before
their children. The daemon reuses a listed session when retrying its terminal and skips a live
session that satisfies the saved entry. It lists saved exits and sessions with no agent session ID
without queuing them for terminal recovery. When it registers a session, it submits `process_lost`
ends for its stored unfinished turns without replaying their prompts. The store records each turn's
end and its `turn.ended` event in one transaction, so the next restart cannot emit that end again. A
saved headless session waits for its next turn, and a headless turn that starts while terminal
recovery is queued takes precedence over that recovery.

Resolve the target binding during registration, before terminal revival. Pass the saved terminal
options to the current adapter for the session's agent. Use the local target for a legacy row
without a target. Upgrade an unversioned remote binding only when the provider confirms the existing
host. Creating a host cannot establish that binding. Preserve the launch checks on the recovery
path. Missing or changed targets, missing adapters, agents without terminal support, invalid plugin
directories and [credential refusals](../access/runtime-credentials.md) can leave a row listed
without a terminal. If the daemon refuses recovery for one row, keep the other rows eligible for
recovery.

Use `session.adopt` to request a terminal for a listed session. The daemon checks whether the
session can resume and returns `session_dead` if it cannot. The daemon waits for any headless run to
stop before using the same terminal revival path, because the new terminal uses the same agent
session. If the session stops qualifying for adoption, the daemon can return `no_such_session`.

When a provider confirms that it kept the process, the daemon can recover the last recorded state,
such as working or blocked, if the agent has yet to report a fresh state. A fresh process resumes
the conversation without a prompt.

Keep the local and remote boot queues independent once registration finishes. Once a queued attempt
has a terminal, wait for a start, confirmed reattachment, launch failure or the boot wait limit
before the next attempt. When the wait limit expires, move on to the next attempt. A start can still
arrive later. The daemon retries adoption refusals with `host_unavailable` or `broker_not_ready` for
a limited number of rounds. Recheck eligibility after preparing the host so a retry respects a stop
and leaves a started headless turn in control.

## The restart report

Before stopping the old daemon, the worker reads the saved fleet through that daemon or falls back
to the store. After the replacement starts, the worker requests a restore, then checks the session
listing against those atc IDs.

The worker counts a row saved as exited once the row appears in the listing. For a row saved as
non-exited, the worker requires `alive` and `pty` mode in the listing, so an intentionally headless
session can appear as a failure. If the worker cannot read the saved fleet before stopping the old
daemon, it checks the rows the replacement reports as stored and cannot account for any missing
rows. Check the listing separately from the restore count so registration alone cannot count as
recovery.
