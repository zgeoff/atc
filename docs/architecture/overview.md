# atc architecture

A daemon owns its sessions, including their live processes, queued work, and recovery records. The
user can close the terminal UI (TUI) while an agent keeps running because the daemon holds the
agent's terminal. MCP exposes session operations as tools, and the gateway lets one caller reach a
fleet of daemons. A request for a session still runs under the rules of the daemon that owns it.

## Request path

```mermaid
flowchart LR
    Direct["TUI or CLI"] --> Peer["Daemon request handler"]
    MCP["MCP tools"] --> Fleet["Fleet router"]
    RPC["Gateway /rpc"] --> Fleet
    Fleet -->|single-daemon MCP| Peer
    Fleet -->|gateway| Route["Gateway routing"]
    Route -->|daemon request| Peer
    Peer --> Operation["Daemon operation"]
    Operation -->|when execution is needed| Target["Execution target"]
```

The fleet router checks procedure scopes for both MCP tools and the typed gateway API. Keep session
and target checks in the daemon because direct clients bypass that router. The daemon checks a TCP
token during the handshake and requires a listed principal for TCP session requests. See
[request authority](access/request-authority.md).

Daemon peers exchange newline-delimited JSON and start with `daemon.hello`. The contract major check
returns `protocol_mismatch` when the majors differ. Within a major version, the daemon client checks
feature requirements for gated input fields. See [API compatibility](requests/api-compatibility.md).

The gateway uses daemon-qualified IDs to preserve ownership across requests. It refuses a request
whose explicit daemon conflicts with its IDs, and fleet reads can return results from reachable
daemons alongside the state of the others. The TUI connects to daemons directly and keeps track of
which one supplied a session. See [daemon routing](requests/daemon-routing.md).

The gateway binds a keyed request before sending, and the daemon records an effect reference when it
claims the key. Preserve both records so retries stay on the bound daemon while the binding lasts.
See [idempotency](requests/idempotency.md).

## Processes and hosts

```mermaid
flowchart LR
    UI["TUI or CLI"] -->|local socket or TCP| D["atc daemon"]
    Model["MCP client"] -->|stdio or HTTP| MCP["atc mcp"]
    MCP -->|local socket or TCP| D
    Remote["MCP client or API program"] -->|HTTP| G["atc-gateway"]
    G -->|TCP| D
    G -->|TCP| Other["Other daemons"]
    D <-->|local process and reporter socket| Local["Agent on daemon host"]
    D <-->|provider connection and relay| Guest["Agent in container or VM"]
```

An execution target is a configured place to run an agent. The execution provider controls processes
and host access, and the agent adapter supplies the agent's launch and reporting rules. When
restoring a terminal, the daemon checks the saved target identity and required capabilities. See
[execution targets](execution/targets.md) and [agent integration](sessions/agent-integration.md).

The daemon runs terminal sessions through pseudo-terminals (PTYs) and runs headless turns without
one. A TUI attaches to a live terminal session, then draws the agent screen with its own views
layered over it. A disconnect releases the client's attachment while the daemon keeps running the
session. See [turns](sessions/turns.md), [terminal attachment](sessions/terminal-attachment.md), and
[the TUI compositor](tui/compositor.md).

A replacement daemon reads the session's intended state before it tries to recover the process. It
can reattach to a surviving terminal where the provider supports it, or resume an agent that has a
resumable transcript. A restored session can appear in the fleet before it can accept terminal
input. See [session recovery](sessions/recovery.md).

## State and stores

| Owner                                | State it holds                                                                                                                                                                                                                                                     |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Daemon state database                | Daemon identity, fleet and ownership records, turns, the message inbox, the event trail, and restart results. It holds effect records for keyed requests, workspace and runtime credential records, published session records, and launch history and preferences. |
| Daemon process and state files       | Live process handles, attachments, and screen models in memory. The daemon writes a discovery record and a separate status snapshot that scripts can read.                                                                                                         |
| Execution host                       | Working directories and agent-owned logs. The fleet records where to find them.                                                                                                                                                                                    |
| Daemon's pi store                    | A separate SQLite conversation store for a pi session, which the daemon serves to the host of its current turn.                                                                                                                                                    |
| Gateway binding database             | The daemon selected for a keyed operation and the state of the gateway's send.                                                                                                                                                                                     |
| HTTP server's authorization database | OAuth clients, grants, passkeys and tokens, plus webhook subscriptions, callback verification and delivery positions.                                                                                                                                              |
| TUI                                  | A local cache of workspace listings and an in-memory model of the attached screen.                                                                                                                                                                                 |

The local event socket sends a fleet snapshot and live updates. Cursor reads, resumable streams and
webhook delivery use the stored trail, so a caller with a valid cursor can pick up while the events
are retained. The gateway merges reads from trails that stay with their daemons. See
[event delivery](requests/event-delivery.md).

The daemon keeps queued messages in its inbox so it can deliver them after recovery. See
[message delivery](sessions/message-delivery.md).

The daemon records a workspace's checkout separately from the files on the execution host. It
records guest credential bindings separately from the broker that supplies credentials. Those
records let it check what it is about to use or remove. See [workspaces](execution/workspaces.md)
and [runtime credentials](access/runtime-credentials.md).

A session record can locate a transcript on its execution host. For pi, the daemon can read the
conversation from its own store while the host is unavailable. See
[transcripts](sessions/transcripts.md).

## Configuration

The daemon owns the configuration used for launches. Keep the distinction between settings the
running daemon can reload and settings it reads at startup, so a config edit does not imply that an
existing process has changed. See [config reload](execution/config-reload.md).
