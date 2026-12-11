# Daemon routing

A session ID identifies a session within the daemon that hosts it. The TUI pairs each session ID
with its daemon because it talks directly to each daemon. The gateway returns a qualified ID that
carries the daemon's name and incarnation, so a later request can find the daemon that holds the
session. A fleet list reports which daemons answered so the user can tell a missing result from an
empty list.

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
characters of the daemon's persistent state identity, `daemonID`. A restart that keeps the state and
registry name preserves the gateway's qualification of existing IDs. A registry rename or a change
to the incarnation makes old references fail to resolve.

The fleet router applies the same operation rules for MCP and the typed API. See
[request authority](../access/request-authority.md) for which callers can use those operations and
what the daemon checks when the gateway forwards a request.

## TUI session keys

Keep the daemon and the local session ID together when selecting a row, updating the session list,
or sending a request. The TUI identifies the daemon from the connection that supplied a list or
event, so two daemons can report the same local ID without sharing a row or receiving each other's
input. The spawn picker uses the chosen daemon for directory and agent choices and for any
attachment it opens after the spawn.

In the combined TUI, the local daemon is primary and the valid entries in `daemons` supply the
remote links. With `atc tui --daemon <name>`, the named daemon is the sole link. An unknown or
invalid entry fails that launch. When a secondary link drops, the TUI hides its rows and reports the
link state while the other links remain usable. That link becomes usable again after reconnecting,
refreshing its sessions and trying to refresh its agent list. An action whose daemon link is
unavailable fails on that link, so it cannot reach a different session on the primary daemon.

## Gateway registry and connections

The registry pins a name, address and full `daemonID` for each daemon and requires `defaultDaemon`
to name one of its entries. The gateway needs a token for each entry before it can serve. The daemon
checks that token at the handshake, and the gateway compares the returned `daemonID` with the pin.
That comparison protects requests meant for the old state when another daemon answers at the same
address. A daemon that rejects the gateway token yields `daemon_unauthorized`. An unreachable
daemon, a different state identity or an incompatible handshake yields `daemon_unavailable`, with a
reason for identity or compatibility failures.

## Requests to one daemon

The gateway uses the qualified ID to pick the initial daemon for a request. Without such an ID, the
initial choice is the explicit `daemon` if supplied and `defaultDaemon` otherwise. An unknown
explicit name or a disagreement between that name and the ID yields `bad_args`. The gateway refuses
routing references it cannot resolve in the registry or that resolve to different daemons. It
reports `no_such_session` for a rejected session or parent ID and `bad_args` for a rejected message,
note or answer reference.

A retry with a bound idempotency key can use the original daemon even when the retry omits the name
and the default points elsewhere. See [idempotency](./idempotency.md).

Keep the ID translation symmetric. The daemon receives its own IDs, and the gateway qualifies
routing references in replies and refusals. The gateway also puts the daemon name and incarnation in
the session locator while preserving its execution target. When adding a result field that carries
an ID, decide whether it names an item the gateway can route or belongs to an agent or execution
target. Qualifying an agent's own session ID would change what that agent can look up.

## Partial fleet results

The gateway checks every registered daemon in parallel for `session.list`, `agents.list` and
`daemons.list`. It bounds how long it waits for each daemon, so it can return the other results
while a slow daemon's call is still pending. A session list combines rows from the daemons that
answered and reports a state for every registry entry. An agent list keeps each roster under its
daemon name and gives a failed daemon a state without a roster. Keep these states even when the
session list is empty.

`daemons.list` reports the handshake state, the pinned ID, and the build and features when the
connection has passed the handshake. A daemon can be `up` there and still refuse an operation. The
gateway reports a daemon's refusal of a list operation as `refused` and a list timeout or
unreachable link as `down`. It reports a rejected connection token as `unauthorized`, a failed
identity check as `changed`, and a failed compatibility check as `mismatched`. When the gateway
retries after a lost connection, it reconnects to the same daemon.

An event read filtered to a session goes to that session's daemon. An unfiltered read merges pages
across the fleet and retains the position of an unavailable daemon. See
[event delivery](./event-delivery.md).
