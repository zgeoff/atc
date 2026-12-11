# atc architecture

A daemon owns its sessions, including their live processes, queued work, and recovery records. You
can close the terminal UI (TUI) while an agent keeps running because the daemon holds the agent's
terminal. You can use MCP tools to operate on sessions and use the gateway to reach a fleet of
daemons. The daemon that owns a session applies its own rules to requests for that session.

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

Daemon peers exchange newline-delimited JSON and start with `daemon.hello`. The daemon returns
`protocol_mismatch` during the handshake when the contract major versions differ. Within a major
version, the daemon client checks for features that gated input fields require. See
[API compatibility](requests/api-compatibility.md).

The gateway uses daemon-qualified IDs to preserve ownership across requests. If you specify a daemon
that conflicts with the request's IDs, the gateway refuses the request. When you read the fleet, you
can get results from reachable daemons along with the state of the others. The TUI connects to
daemons directly and tracks which one supplied each session. See
[daemon routing](requests/daemon-routing.md).

The gateway binds keyed requests before forwarding and routes retries to the bound daemon. The
daemon records an effect reference when claiming the key so it can answer retries without repeating
the operation. See [idempotency](requests/idempotency.md).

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
one. A TUI attaches to a live terminal session and draws its own views over the agent screen. When
the client disconnects, its attachment ends and the daemon keeps running the session. See
[turns](sessions/turns.md), [terminal attachment](sessions/terminal-attachment.md), and
[the TUI compositor](tui/compositor.md).

A replacement daemon reads the session's intended state before it tries to recover the process. The
daemon can reattach to a surviving terminal if the provider supports reattachment, or resume an
agent with a resumable transcript. You can see a restored session in the fleet before the session
can accept terminal input. See [session recovery](sessions/recovery.md).

## State and stores

| Owner                                | State it holds                                                                                                                                                                                                                                                     |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Daemon state database                | Daemon identity, fleet and ownership records, turns, the message inbox, the event trail, and restart results. It holds effect records for keyed requests, workspace and runtime credential records, published session records, and launch history and preferences. |
| Daemon process and state files       | Live process handles, attachments, and screen models in memory. The daemon writes a discovery record and a separate status snapshot that scripts can read.                                                                                                         |
| Execution host                       | Working directories and agent-owned logs. Look up their locations in the fleet records.                                                                                                                                                                            |
| Daemon's pi store                    | A separate SQLite conversation store for a pi session, which the daemon serves to the host of its current turn.                                                                                                                                                    |
| Gateway binding database             | The daemon selected for a keyed operation and the state of the gateway's send.                                                                                                                                                                                     |
| HTTP server's authorization database | OAuth clients, grants, passkeys and tokens, plus webhook subscriptions, callback verification and delivery positions.                                                                                                                                              |
| TUI                                  | A local cache of workspace listings and an in-memory model of the attached screen.                                                                                                                                                                                 |

The local event socket sends a fleet snapshot and live updates. You can resume with a valid cursor
while the daemon retains the events, because cursor reads, resumable streams and webhook delivery
use the stored event trail. The gateway merges reads from the event trails that each daemon keeps.
See [event delivery](requests/event-delivery.md).

The daemon keeps queued messages in its inbox so it can deliver them after recovery. See
[message delivery](sessions/message-delivery.md).

The daemon records a workspace's checkout separately from the files on the execution host. It
records guest credential bindings separately from the broker that supplies credentials. The daemon
uses those records to check what it is about to use or remove. See
[workspaces](execution/workspaces.md) and [runtime credentials](access/runtime-credentials.md).

You can use a session record to locate a transcript on its execution host. For pi, the daemon can
read the conversation from its own store while the host is unavailable. See
[transcripts](sessions/transcripts.md).

## Configuration

The daemon owns the configuration for launches. To tell whether a config edit affects an existing
process, check which settings the running daemon can reload and which it reads at startup. See
[config reload](execution/config-reload.md).
