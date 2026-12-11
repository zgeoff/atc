# API compatibility

Atc clients and servers can run different releases. The daemon checks the contract major and wire
protocol number during the handshake, and the gateway checks the major on typed API calls. The
daemon advertises features so clients can check support on calls that need them. Keep changes
additive within a major to support independent updates.

The contract major is the first number of the atc version published in `@atcx/contract`. Clients use
the daemon feature names in the `daemon.hello` answer to see which behavior they can request on that
connection.

See [request authority](../access/request-authority.md) for what an admitted caller can do,
[daemon routing](./daemon-routing.md) for how the gateway picks a daemon, and
[daemon recovery](../sessions/recovery.md) for what happens when the user replaces a daemon.

## The daemon handshake

Send `daemon.hello` as the first call on each socket. The daemon accepts it only once per socket.
The terminal client, MCP server and gateway share the daemon client, which waits for a valid hello
answer before exposing the connection to callers.

On TCP, the daemon checks the bearer token before reporting a version mismatch. On a Unix socket, or
after verifying the TCP token, the daemon checks the raw major before validating the hello fields.
It returns `protocol_mismatch` for a missing or different major even if the request has unknown
fields. If the daemon reaches the wire protocol check and finds the wrong number, it returns
`protocol_mismatch`. The daemon returns `bad_args` if it finds an unknown field during hello schema
validation. Keep the hello input strict because the client learns the daemon's features from the
answer and cannot check support before it sends the hello.

When the daemon rejects a version, it sends its major and protocol number, then closes the
connection. The client can also report `protocol_mismatch` when it receives an answer in an older
wire format or an answer that fails the hello schema. The client may report this error without
version details. Use any reported version to diagnose the mismatch. Sending the server's number does
not change the client's contract.

Outside a restart, the terminal client accepts a compatible local daemon with a different build. If
the local daemon has a version mismatch, the terminal client must identify the daemon process before
offering the user a restart to confirm. If the daemon reports a higher major, the terminal client
asks the user to update or reopen the client. If the remote daemon has a version mismatch, the
terminal client rejects the connection and skips local fallback.

## The gateway's contract major

Send the program's contract major in `x-atc-major` on every `/rpc` call. When the gateway has
authenticated and decoded a call to a recognized procedure, it checks the major before running the
operation. If the major is missing, malformed or different, the gateway returns `protocol_mismatch`
and `gatewayMajor`. MCP clients use MCP's own `initialize` negotiation. The `/mcp` tools and `/rpc`
procedures share the fleet router, so their calls to a daemon use the same downstream compatibility
checks.

The gateway opens its own connection to the selected daemon. It checks the build in the daemon's
hello answer. The gateway reports a handshake mismatch as `daemon_unavailable` and shows
`mismatched` in daemon status results. If the build has no readable version or a matching daemon
lacks known features, the gateway warns once per connection and keeps the daemon available.

## Feature checks on calls

The client keeps the daemon's feature names with the connection and reads them again on reconnect.
If the daemon omits the feature list, the client treats it as empty. When a request relies on a new
field, the sender can get a successful answer for the old behavior because ordinary request schemas
can discard unknown fields. For daemon calls that follow hello, map new optional fields that change
behavior to features the daemon advertises. If the caller supplies a mapped field and the daemon
lacks the corresponding feature, the shared daemon client returns `feature_missing` before sending
the call. The shared client makes the same check when the gateway forwards a call. If a request
passes the access checks and calls a procedure the daemon does not serve, the daemon answers
`unknown_method` and keeps the connection usable.

Omit a field mapped to a feature only when the old behavior is safe for that call. When initializing
its terminal stream, the terminal client asks for full replay if the daemon advertises it and uses
screen replay otherwise. When the terminal client requests a narrower viewing principal on a remote
connection, it requires the daemon to confirm `daemon.hello.viewer` before using the connection. An
older daemon that silently drops the viewer field could otherwise send output from the principal's
wider view. See [terminal attachment](../sessions/terminal-attachment.md) for how the client
rebuilds the screen.

## Published contract changes

Keep existing requests valid and make new answer fields optional because an older server can still
answer a newer client. Accept additions when reading answers and events. The daemon client skips
unknown event kinds in its live subscription. The fleet router preserves extra fields and accepts
new string enum values when it checks answers across releases. The router still rejects answers with
the wrong shape. It can return `internal` if a required field is missing or a field has the wrong
type.

Run `bun run check:contract-compat` to compare the readable JSON Schemas for published daemon, fleet
and clone mirror procedures and daemon events with those from the latest full atc release tag in the
clone. The check reads the baseline with the dependencies that release pinned. The check flags
changes such as removed procedures, narrowed inputs and newly required fields unless the pull
request title or a commit since the baseline marks a breaking change. When the check treats a new
optional input field as additive, give a feature entry or a written reason why ignoring it leaves
behavior unchanged. A new input field in the strict hello is itself breaking. Review changes to
behavior separately, since the schema comparison cannot see what a call does with a valid input.

Run `bun run check:contract` to compare the emitted TypeScript declarations for `@atcx/contract` and
`@atcx/client` with their committed snapshots. The check catches changes to the types programs build
against even when the wire schemas stay the same. When you change either snapshot, put `!` in the
pull request's Conventional Commit title so the release raises the major.
