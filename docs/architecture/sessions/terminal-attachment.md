# Terminal attachment

The daemon sets one terminal size per session using the sizes that attached clients request.
Read-only watchers use the emulator's dimensions for a captured replay. The daemon keeps a screen in
memory even when nobody is connected, so clients can rebuild a view from a replay and continue with
live output. A client that falls behind needs a fresh replay because a missing chunk can leave its
terminal in the middle of an escape sequence.

The daemon's terminal emulator interprets the agent's output. A replay contains the terminal data
clients need to reconstruct the view from that emulator. A snapshot contains the replay, the
emulator's dimensions, and the last output sequence number the replay covers.

See [TUI compositor](../tui/compositor.md) for how the TUI draws its copy of the screen, and
[session recovery](./recovery.md) for how the daemon restores sessions after a restart.

## Shared dimensions

The daemon keeps one size request for each connection and session. It takes the smallest requested
width and height independently, even if no client asked for that pair. When the window has room, the
TUI reserves one row for its own display before requesting a height.

When a client attaches, the daemon applies any change to the shared size before capturing the
replay. It batches later resize requests and client departures to limit resize signals. When the
last client leaves, the daemon keeps the applied size. If the provider cannot resize the agent's
terminal, the daemon reports the negotiated size in `SessionResized` and the agent's terminal keeps
its existing size.

Pass both dimensions to `session.resize` as positive whole numbers within the protocol limit. The
daemon returns `bad_args` if the requesting connection is not attached to the session. For a visible
session, the daemon removes both of the connection's subscriptions on `session.detach` and accepts
repeat calls. When the connection closes, the daemon releases its subscriptions so its size request
no longer affects the other clients.

## Attachments and watches

When a client calls `session.attach`, the daemon records that the user opened the session and clears
the session's finished-turn indicator. The daemon treats a turn that finishes while a client is
attached as seen. The TUI keeps its attachment while the session list covers the terminal and
releases it when switching sessions, so the old session can grow to fit the clients that still show
it. Use `session.watch` to subscribe to output without requesting a size, updating the last attach
time or marking a turn as seen.

Both calls return `no_such_session` for a missing or hidden session and `session_dead` for a visible
session without a live terminal. For a visible session with a live terminal, the daemon checks the
target binding. If the provider lacks the attach capability, the daemon returns
`unsupported_operation`. After capturing the replay for a scoped watch, the daemon checks visibility
again and drops the subscription if the caller can no longer see the session. Before queueing live
output, the daemon checks that the session is still visible to the connection. See
[execution targets](../execution/targets.md) and
[request authority](../access/request-authority.md).

To read a session's screen once as text, call the MCP tool `atc_terminal_read` or the gateway's
`session.screen`. Both read from the same emulator. A successful read confirms only that the daemon
has a screen in memory, since it can return the last screen from a stopped session. For a visible
session without a captured screen, the daemon returns `session_dead`.

## Replays for attached clients

The daemon feeds its emulator before sending `SessionOutput` to clients. Sequence numbers count live
chunks offered to subscribers. The daemon feeds the emulator even when nobody subscribes, so the
screen can change without advancing the sequence number.

When the TUI starts a fresh emulator, it requests `full` replay if the daemon advertises
`full-replay`. The daemon captures the visible rows of the normal buffer and, when active, the
alternate buffer used by full-screen programs. The TUI restores state such as saved cursors and
input modes from the replay so later output and keystrokes use that state. The replay omits
scrollback. If the daemon does not advertise `full-replay`, the TUI uses the default `screen`
replay, a repaint sent as ordinary output. See
[API compatibility](../requests/api-compatibility.md).

When replacing a replay, keep the remaining chunks of any `SessionReplay` the connection has started
sending. You can replace an unsent replay. When you do, you can discard any live chunks the
replacement covers. The TUI resets its emulator at the first chunk and draws the replay after
parsing the last chunk. Then it applies live output with sequence numbers above the replay's last
sequence number. When a resize follows output, apply the resize after the emulator parses that
output.

When a connection's event queue runs out of space for terminal output, the daemon drops further
output for that session until the queue drains. When the queue drains, the daemon queues
`SessionDesync` if the session is still visible to the connection. The daemon tries to send a new
replay to an attached client. A client that only watches requests a new snapshot because ordinary
output does not mark the bounds of a repaint. When a non-primary daemon reconnects, the TUI
reattaches to its focused live session from the terminal or session list and starts a fresh
emulator.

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

After the emulator parses the queued output, read the replay, sequence and emulator dimensions
together. A pending size request can differ from the emulator's dimensions. The WebSocket viewer
sends a resize after the snapshot if its last known size differs from the captured size.

The MCP server for one daemon serves a read-only WebSocket at `/sessions/<id>/pty`. It uses a daemon
connection per viewer, so one slow viewer can drop output without holding up others. The server
sends snapshots, resize messages, `state` updates and `closed` notices as JSON text frames and live
output as binary frames. The server requests a fresh snapshot if it detects a gap, receives
`SessionDesync` or loses output while a snapshot is pending. If the WebSocket backs up, the server
drops output and waits for the WebSocket to drain before taking another snapshot.

The server checks the host, any supplied origin, and the WebSocket protocol before accepting an
owner token or an OAuth token with `read`. It checks that the client can watch the session before
upgrading. It returns HTTP 404 for a missing or hidden session and HTTP 409 for a session without a
live terminal. The server closes the WebSocket when the daemon reports that the session has exited
or was removed, the daemon connection closes, or an OAuth read check fails.
