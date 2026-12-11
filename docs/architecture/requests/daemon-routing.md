# Daemon routing

A session ID identifies a session within the daemon that hosts it. The TUI pairs each session ID
with its daemon because it talks directly to each daemon. The gateway returns a qualified ID that
carries the daemon's name and incarnation, so a later request can find the daemon that holds the
session. Check which daemons answered a fleet list to tell a missing result from an empty list.

```mermaid
flowchart LR
    TUI -->|"Daemon and local ID"| Link["TUI daemon link"]
    MCP["/mcp"] --> Router["Fleet router"]
    RPC["/rpc"] --> Router
    Router --> Routing["Gateway routing"]
    Routing -->|"One daemon"| Connection["Gateway daemon connection"]
    Routing -->|"Fleet list"| Collect["Fleet list collection"]
    Collect -->|"Each registered daemon"| Connection
    Link -->|"Local ID"| Daemon["Session daemon"]
    Connection -->|"Local ID for session requests"| Daemon
```

A qualified ID has the form `<daemon>.<incarnation>.<local-id>`. The incarnation is the first eight
characters of the daemon's persistent state identity, `daemonID`. Existing qualified IDs survive a
restart if the daemon keeps its state and registry name. If you rename the registry entry or the
incarnation changes, the gateway can no longer resolve old references.

The fleet router applies the same operation rules for MCP and the typed API. See
[request authority](../access/request-authority.md) for which callers can use those operations and
what the daemon checks when the gateway forwards a request.

## TUI session keys

Keep the daemon and the local session ID together when selecting a row, updating the session list,
or sending a request. The TUI identifies the daemon from the connection that supplied a list or
event, so two daemons can report the same local ID without sharing a row or receiving each other's
input. The spawn picker uses the chosen daemon for directory and agent choices and for any
attachment it opens after the spawn.

In combined mode, the TUI uses the local daemon as primary and connects to each valid entry in
`daemons` as a remote link. Run `atc tui --daemon <name>` to connect only to the named daemon. The
TUI fails to launch if that entry is unknown or invalid. When a secondary link drops, the TUI hides
its rows and reports the link state while the other links remain usable. The TUI makes the link
usable again after it reconnects, refreshes the sessions and tries to refresh the agent list. The
TUI fails an action if its daemon link is unavailable, so the action cannot reach a different
session on the primary daemon.

## Gateway registry and connections

In the registry, pin a name, address and full `daemonID` for each daemon. Set `defaultDaemon` to one
of the entries. Give the gateway a token for each entry before it can serve requests. The daemon
checks that token at the handshake. The gateway compares the returned `daemonID` with the pin to
keep requests for the old state from reaching a different daemon at the same address. The gateway
returns `daemon_unauthorized` if the daemon rejects the token. It returns `daemon_unavailable` if
the daemon is unreachable, the state identity differs or the handshake is incompatible. It includes
a reason for identity or compatibility failures.

## Requests to one daemon

The gateway uses the qualified ID to pick the initial daemon for a request. Without a qualified ID,
the gateway starts with the supplied `daemon` or falls back to `defaultDaemon`. It returns
`bad_args` if it does not recognize the supplied daemon name or if the name disagrees with the ID.
The gateway refuses routing references it cannot resolve in the registry or that resolve to
different daemons. It reports `no_such_session` for a rejected session or parent ID and `bad_args`
for a rejected message, note or answer reference.

When you retry with a bound idempotency key, the gateway can use the original daemon even if you
omit the name and the default points elsewhere. See [idempotency](./idempotency.md).

Send the daemon its own IDs and qualify routing references in gateway replies and refusals. The
gateway also puts the daemon name and incarnation in the session locator while preserving its
execution target. When adding a result field that carries an ID, check whether the gateway can route
the item by that ID or whether the ID belongs to an agent or execution target. Qualifying an agent's
own session ID would change what that agent can look up.

## Partial fleet results

The gateway checks every registered daemon in parallel for `session.list`, `agents.list` and
`daemons.list`. It limits how long it waits for each daemon so it can return the other results while
a slow daemon's call is still pending. For a session list, the gateway combines rows from the
daemons that answered and reports a state for every registry entry. For an agent list, it keeps each
roster under its daemon name and reports only the state for a daemon that failed. Keep these states
even when the session list is empty.

`daemons.list` reports the handshake state, the pinned ID, and the build and features when the
connection has passed the handshake. A daemon can be `up` there and still refuse an operation. The
gateway reports a daemon's refusal of a list operation as `refused` and a list timeout or
unreachable link as `down`. It reports a rejected connection token as `unauthorized`, a failed
identity check as `changed`, and a failed compatibility check as `mismatched`. When the gateway
retries after a lost connection, it reconnects to the same daemon.

When you filter an event read to a session, the gateway sends it to that session's daemon. For an
unfiltered read, the gateway merges pages across the fleet and retains the position of an
unavailable daemon. See [event delivery](./event-delivery.md).
