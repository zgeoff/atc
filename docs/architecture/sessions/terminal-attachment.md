# Terminal attachment

The daemon negotiates one terminal size per session from attached clients' requests. Read-only
watchers use the emulator's dimensions for a captured replay. The daemon keeps a screen in memory
even when nobody is connected, so clients can rebuild a view from a replay and continue with live
output. A client that falls behind needs a fresh replay because a missing chunk can leave its
terminal in the middle of an escape sequence.

A replay is terminal data that reconstructs a view from the daemon's terminal emulator, which
interprets the agent's output. A snapshot pairs a replay with its dimensions and the last output
sequence number it covers.

See [TUI compositor](../tui/compositor.md) for how the TUI draws its copy of the screen, and
[session recovery](./recovery.md) for how the daemon restores sessions after a restart.

## Shared dimensions

The daemon keeps a size request per connection and session. It takes the smallest requested width
and height independently, even if no client asked for that pair. When the window has room, the TUI
reserves one row for its own display before requesting a height.

The daemon applies changes to the shared size before capturing the attach replay. It batches later
resize requests and departures to limit resize signals. The last departure leaves the applied size
in place. With a provider that cannot resize, `SessionResized` reports the negotiated size while the
agent's terminal keeps its existing size.

`session.resize` requires both dimensions as positive whole numbers within the protocol limit and
returns `bad_args` if that connection is not attached to the session. For a visible session,
`session.detach` removes both subscriptions for the connection, and a repeat detach succeeds.
Closing the connection releases its subscriptions, so a disconnected client cannot hold other
clients to its size.

## Attachments and watches

`session.attach` records that the user opened the session and clears the session's finished-turn
indicator. The daemon treats a turn that finishes while a client is attached as seen. The TUI keeps
its attachment while the session list covers the terminal and releases it when switching sessions,
so the old session can grow to fit the clients that still show it. `session.watch` subscribes to
output without requesting a size, changing attach recency or acknowledging a turn.

Both calls return `no_such_session` for a missing or hidden session and `session_dead` for a visible
session without a live terminal. For a visible session with a live terminal, the daemon checks the
target binding and refuses a provider without the attach capability with `unsupported_operation`. It
rechecks visibility after a scoped watch captures its replay and drops the subscription if the
session has left the caller's reach. Before queueing live output, the daemon checks that the session
is still visible to the connection. See [execution targets](../execution/targets.md) and
[request authority](../access/request-authority.md).

The MCP tool `atc_terminal_read` and the gateway's `session.screen` take a one-time text reading
from the same emulator. A stopped session can still return its last screen from memory, so a
successful read says only that the daemon has a screen. For a visible session without a captured
screen, the read returns `session_dead`.

## Replays for attached clients

The daemon feeds its emulator before sending `SessionOutput` to clients. Sequence numbers count live
chunks offered to subscribers. The emulator also takes output while nobody subscribes, so the screen
can change while the sequence stays put.

When the TUI starts a fresh emulator, it requests `full` replay if the daemon advertises
`full-replay`. The daemon captures the visible rows of the normal buffer and, when active, the
alternate buffer used by full-screen programs. The replay restores state such as saved cursors and
input modes so later output and keystrokes are interpreted in the right context. It leaves
scrollback behind. Without the feature, the TUI uses the default `screen` replay, a repaint sent as
ordinary output. See [API compatibility](../requests/api-compatibility.md).

When replacing a replay, keep the remaining chunks of any `SessionReplay` the connection has started
sending. The connection can replace an unsent replay and discard live chunks already covered by its
replacement. The TUI resets its emulator at the first chunk, waits until it has parsed the last
chunk before drawing the replay, and applies live output above the replay's sequence. A resize that
follows output must take effect after the emulator parses that output.

When a connection's event queue runs out of space for terminal output, the daemon drops further
output for that session until the queue drains. On drain, the daemon queues `SessionDesync` if the
session is still visible to the connection. It tries to send a new replay to an attached client. A
client that only watches requests a new snapshot because a repaint sent as ordinary output has no
snapshot boundary. When a non-primary daemon reconnects, the TUI reattaches to its focused live
session from the terminal or session list and starts a fresh emulator.

## Snapshots for watchers

```mermaid
sequenceDiagram
    participant Watcher
    participant Daemon
    Watcher->>Daemon: session.watch
    Note over Daemon: Subscribe before capture
    Daemon-->>Watcher: Live output can arrive during capture
    Daemon-->>Watcher: Snapshot with emulator size and sequence
    Note over Watcher: Apply snapshot, then output above its sequence
```

Read the sequence and emulator dimensions with the replay after the emulator has parsed the queued
output. A pending size request can differ from the emulator's dimensions. The WebSocket viewer sends
a resize after the snapshot if its last known size differs from the captured size.

The MCP server for one daemon exposes a read-only WebSocket at `/sessions/<id>/pty`. It uses a
daemon connection per viewer, so one slow viewer can drop output without holding up others. The
server sends snapshots and resize messages as JSON text frames and live output as binary frames. It
requests a fresh snapshot when it sees a gap or `SessionDesync`, or loses output while a snapshot is
pending. If the WebSocket backs up, the server drops output and waits for it to drain before taking
another snapshot.

The endpoint checks the host, any supplied origin, and the WebSocket protocol before accepting an
owner token or an OAuth token with `read`. It checks that the session can be watched before
upgrading, so a missing or hidden session returns HTTP 404 and a session without a live terminal
returns HTTP 409. The server closes the WebSocket when the daemon reports that the session has
exited or was removed, the daemon connection closes, or an OAuth read check fails.
