# Request authority

atc decides which operations a caller can use and which sessions those operations can reach. The
HTTP server checks the bearer grant for the operation, and the daemon checks the caller's reach
using its own state. A client on the local socket starts with the daemon owner's authority and can
narrow it by naming a principal. A client on a remote session's bridge uses the authority of that
session.

```mermaid
flowchart LR
    Local["Local Unix-socket client"] -->|Owner-only socket| Daemon["Daemon checks"]
    HTTP["HTTP MCP or gateway RPC"] -->|Verified principal and scopes| Fleet["Fleet router"]
    Fleet -->|Principal on local socket| Daemon
    Fleet -->|Principal per call| TCP["Authenticated daemon TCP connection"]
    TCP --> Daemon
    Bridge["Remote session bridge"] -->|Session binding and held scopes| Daemon
```

A principal is a caller ID the daemon can map to execution targets. A scope permits a kind of
operation, such as `message` or `transcript`. A session binding ties a bridge to a particular run of
a session on its execution host.

[Daemon routing](../requests/daemon-routing.md) covers how a call finds its daemon.
[Runtime credentials](./runtime-credentials.md) covers how a session gets credentials to run on a
guest.

## Local socket and caller session

The daemon binds its local client, reporter and event sockets with owner-only permissions from
creation. A process running under the daemon's user account inside a local session can use the
client socket as the owner. Stdio MCP lists tools with the full set of scopes and relies on the
daemon for access checks. With a bridge marked by `ATC_BRIDGE` and `ATC_SOCKET`, stdio MCP uses it
when no named daemon is selected, and the daemon checks the session grant.

Keep the caller's session separate from its principal. On Linux, when the daemon can trace the
socket peer's process ancestry to a session's terminal process, that session takes precedence over a
claim in `daemon.hello`. The daemon refuses a conflicting claim. When it cannot identify the peer's
session, it uses the declaration, if present. A kernel-identified session still supplies the message
sender and counts for `session.scope.add` when the process drops `ATC_SESSION_ID`. For a resolved
caller session, `session.scope.add` bars additions to its recorded worktrees, branches and pull
requests or those of ancestors reached through parent links.

## HTTP grants and forwarding

The HTTP server takes the principal and scopes from the verified bearer. The gateway's `/rpc` checks
bearers for the same public resource as `/mcp`. The authorization server keeps OAuth grants in its
database and uses static service token grants loaded from a file. The MCP and RPC routes reject
disallowed hosts and foreign browser origins on POST, and challenge missing or invalid bearers. A
bind beyond loopback requires an HTTPS public URL and relies on a proxy or tunnel to terminate TLS.

Put operation rules in the shared fleet router so MCP and `/rpc` enforce the same rules. The router
refuses a missing operation scope as `insufficient_scope` and excludes named principals from
owner-only operations. A spawn can pass on only the `atcAccess` scopes the bearer holds. When a call
that returns one answer supplies a current-scope check, the router runs it before dispatch and after
a successful daemon reply. Revocation can withhold the reply after a daemon has acted. The check
uses the bearer from the call, so another grant for the same client cannot keep that call
authorized. The gateway also periodically rechecks an open event stream for the same principal and
`read`, so an idle stream can lose access.

The gateway opens its shared connection to a daemon with the registry's listener token and checks
the daemon's pinned state identity. It refuses to route an operation without a verified principal.
The gateway and standalone HTTP MCP server forward that principal on individual calls, so callers
can share a daemon connection. The daemon reads the ID from `x-atc-as` and the message label from
`x-atc-as-name`. It refuses malformed headers, since treating them as absent would give a local call
the connection's authority. The forwarding service vouches for the ID and enforces the bearer's
scopes. The daemon checks its own grants for that ID.

## Daemon connection and target grants

The daemon requires `daemon.hello` before serving operations. Its TCP listener checks the bearer
before returning handshake details and refuses owner-only operations even after accepting the token.
The daemon checks TCP handshake names against `principals` and requires a listed per-call principal
for session operations. The connection's `events.subscribe` can omit the per-call principal because
the connection view controls delivery. A TCP handshake with no principal starts with an empty view.
A token reload closes authenticated connections whose token is gone.

The daemon intersects the access of the handshake principal, any handshake `viewer`, and the
per-call principal where supplied. A viewer requires a handshake principal. On the local socket,
naming a principal in either the handshake or the call rules out owner-only operations. The
connection view uses the handshake restrictions to filter events and terminal output. The standalone
server's `/sessions/<id>/pty` binds a separate watch connection to the viewer for OAuth requests and
rechecks the bearer's `read` scope. On a named daemon, the viewer narrows the configured connection
principal. The standalone server can also admit a terminal watch with an owner token when bound to
loopback. [Terminal attachment](../sessions/terminal-attachment.md) covers what a watch sends.

The daemon builds grants from target names and their configured identities. With a valid config and
no `principals` setting, named requests on the Unix socket get the built-in local target, while TCP
has no listed principal to accept. With the setting present, an unlisted local principal gets an
empty grant. For a principal to see a session, the daemon requires the grants to cover the root and
the sub-sessions in its tree, since an operation on a parent can affect its children. In
`session.get`, a session outside that reach looks missing. The spawn grant check refuses a target
outside the grant with `target_forbidden`, including a resolved default target.

To read or export a full transcript, a named principal must have spawned the session or a session it
descends from through parent or spawner links. Sharing a target permits session visibility without
sharing those logs. Keep that provenance check on the acting principal when a forwarder pools
connections. For scoped calls, the daemon rechecks reach after capturing a watch replay or awaiting
a full log read or export.

## Remote session grants

The daemon gives `atcAccess` only to sessions on remote targets whose agent can take the atc MCP
server. The daemon saves those scopes in the fleet record so it can restore them with the session.
Processes on one guest can reach its bridge sockets, so a session that shares a guest cannot receive
scopes beyond those of the session that owns the host. The binding ties the bridge to a session, its
target and identity, its host, and an epoch that changes with each harness launch. The daemon uses
that binding for reporter traffic, refusing stale bindings and hooks that name a different session.
The storage protocol checks a separate token for the current turn.

For daemon protocol calls on the bridge, the daemon requires a current binding and held grant at
connection open and on calls after `daemon.hello`. The caller cannot act as a principal. Keep the
bridge's method list closed by default and check any scope the method requires. In particular,
`read` covers summary reads and the session event view, and `transcript` separately permits full
reads and exports. A full read or export checks the binding and grant again before returning. When
the bridge connection opens with `read`, its event view admits the session that holds the grant and
its descendants.

The bridge normally reaches its holder and descendants through both parent and spawner links, so a
session spawned beside the holder can still be in reach. A message can also reach the holder's
parent, or its spawner when it has no parent. Kill and forget reach descendants alone. A spawn can
resolve the holder's parent for placement. It uses the holder's own target and can pass on only held
scopes. The daemon refuses workspace sources, which would use the daemon host's files or
credentials, and requires resumes to name an agent session already in reach.
