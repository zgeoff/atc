# Request authority

As a caller, you need permission for the operation and the sessions it affects. The HTTP server
checks the bearer grant for the operation, and the daemon checks the caller's reach using its own
state. On the local socket, you start with the daemon owner's authority and can narrow it by naming
a principal. On a remote session's bridge, you use that session's authority.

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

See [daemon routing](../requests/daemon-routing.md) for how atc routes a call to its daemon and
[runtime credentials](./runtime-credentials.md) for how atc supplies credentials to sessions on a
guest.

## Local socket and caller session

The daemon binds its local client, reporter and event sockets with owner-only permissions from
creation. A process running under the daemon's user account inside a local session can use the
client socket as the owner. Stdio MCP lists tools with the full set of scopes and relies on the
daemon for access checks. When you leave the named daemon unset, stdio MCP uses the bridge marked by
`ATC_BRIDGE` and `ATC_SOCKET` if present. The daemon checks the session grant on that bridge.

Keep the caller's session separate from its principal. On Linux, when the daemon can trace the
socket peer's process ancestry to a session's terminal process, the daemon uses that session and
refuses a conflicting claim in `daemon.hello`. If the daemon cannot identify the peer's session, it
uses the session declared in `daemon.hello`, if present. Even if the peer drops `ATC_SESSION_ID`,
the daemon uses the session it identified through the kernel for the message sender and
`session.scope.add`. Once the daemon identifies the caller's session, it rejects `session.scope.add`
requests to widen the recorded scope of that session or any ancestor reached through parent links.
The rule applies to worktrees, branches and pull requests.

The daemon saves the authoritative session record before publishing a copy to the session. When it
revives the session's terminal, it rebuilds the copy from stored state.

## HTTP grants and forwarding

The HTTP server takes the principal and scopes from the verified bearer. The gateway's `/rpc` checks
bearers for the same public resource as `/mcp`. The authorization server keeps OAuth grants in its
database and uses static service token grants loaded from a file. The MCP and RPC routes reject
disallowed hosts and foreign browser origins on POST, and challenge missing or invalid bearers. If
you bind beyond loopback, use an HTTPS public URL and terminate TLS at a proxy or tunnel.

Put operation rules in the shared fleet router so MCP and `/rpc` enforce the same rules. The router
refuses a missing operation scope as `insufficient_scope` and excludes named principals from
owner-only operations. When you spawn a session, you can pass on only the `atcAccess` scopes your
bearer holds. For a call that returns one answer and supplies a check of the current scopes, the
router runs the check before dispatch and again after a successful daemon reply. If someone revokes
the grant, the router can withhold the reply after the daemon has acted. For a call that acts, that
refusal carries the problem `revoked_after_call`, so the caller knows the action took effect and
does not retry it. The router checks the bearer from the call, so another grant for the same client
cannot keep that call authorized. The gateway periodically checks for the same principal and the
`read` scope on an open event stream. The gateway can cut off access even while the stream is idle.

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
for session operations. You can omit the per-call principal for `events.subscribe` because the
daemon uses the connection view to filter events. If you omit the principal in a TCP handshake, you
start with an empty view. See [listener token reload](../execution/config-reload.md#listener-tokens)
for how token changes affect open connections.

The daemon intersects the access of the handshake principal, any handshake `viewer`, and the
per-call principal where supplied. To set a viewer, supply a handshake principal. On the local
socket, you lose access to owner-only operations if you name a principal in the handshake or the
call. The daemon applies the handshake restrictions when it filters events and terminal output for
the connection. The standalone server's `/sessions/<id>/pty` binds a separate watch connection to
the viewer for OAuth requests and rechecks the bearer's `read` scope. On a named daemon, the viewer
narrows the configured connection principal. The standalone server can also admit a terminal watch
with an owner token when bound to loopback. See
[terminal attachment](../sessions/terminal-attachment.md) for what you receive on a watch.

The daemon builds grants from target names and their configured identities. With a valid config and
no `principals` setting, the daemon grants named principals the built-in local target on the Unix
socket and has no listed principal to accept over TCP. If you set `principals`, the daemon gives an
empty grant to an unlisted principal on the Unix socket. For a principal to see a session, the
daemon requires the grants to cover the root and the sub-sessions in its tree, since an operation on
a parent can affect its children. In `session.get`, a session outside that reach looks missing. When
you spawn a session, the daemon returns `target_forbidden` for any target outside the grant,
including a resolved default target. When a principal's spawn on a target that runs the agent on
another machine names a path workspace, the daemon returns `unauthorized`. The daemon would copy it
from its own host, and a grant for that target does not reach that host. A principal that may start
sessions can still use any skill that the daemon can read, as the owner can, because the owner
trusts each client they grant. The daemon records a session declared in `daemon.hello` as the
spawner only when the principal can see it, because a spawned session can message its spawner.

To read or export a full transcript, a named principal must have spawned the session or a session it
descends from through parent or spawner links. A shared target can give principals visibility into
sessions on that target. To see the full logs, they must also meet the transcript rule. Apply that
rule to the acting principal when a forwarder pools connections. A named principal can resume a
conversation by its ID only when the daemon bound the conversation's log, on that target, to a
session that meets the same rule, because the resumed session gets the full log too. For scoped
calls, the daemon rechecks reach after capturing a watch replay or awaiting a full log read or
export.

## Remote session grants

The daemon gives `atcAccess` only to sessions on remote targets whose agent can take the atc MCP
server. The daemon saves those scopes in the fleet record so it can restore them with the session.
Processes on one guest can reach its bridge sockets, so a session that shares a guest cannot receive
scopes beyond those of the session that owns the host. The daemon binds the bridge to the session,
its target and identity, its host, and an epoch that changes with each harness launch. For reporter
traffic, the daemon checks the binding and refuses stale bindings and hooks that name a different
session. For daemon protocol calls on the bridge, the daemon requires a current binding and held
grant at connection open and on calls after `daemon.hello`. The caller cannot act as a principal.
Allow only explicitly listed methods on the bridge and check any scope each method requires. Use
`read` for summary reads and the session event view. Use `transcript` for full reads and exports,
and `widen` for `session.scope.add`. Before returning a full read or export, the daemon checks the
binding and grant again. If you open a bridge connection with `read`, you can see events for the
session that holds the grant and its descendants.

Through the bridge, you can normally reach the session that holds the grant and its descendants
through both parent and spawner links. A session spawned beside the holder can still be in reach
through a spawner link. You can also send messages to the holder's parent. If the holder has no
parent, you can send messages to the holder's spawner. You can kill or forget only descendants. When
you spawn a session, the daemon can resolve the holder's parent for placement. The daemon uses the
holder's target, and you can pass on only scopes the holder has. The daemon refuses workspace
sources, skill folders and a scope's pull requests because they would use files or credentials from
the daemon host. It refuses pull requests in `session.scope.add` for the same reason. To resume,
name an agent session within the bridge's reach.
