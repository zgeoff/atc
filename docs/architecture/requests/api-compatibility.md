# API compatibility

Atc clients and servers can run different releases. The daemon checks the contract major and wire
protocol number during the handshake, and the gateway checks the major on typed API calls. The
daemon advertises features so clients can check support on calls that need them. Keep changes
additive within a major to support independent updates.

The contract major is the first number of the atc version published in `@atcx/contract`. A daemon
feature is a name in the `daemon.hello` answer that tells the client which behavior it can ask for
on that connection.

See [request authority](../access/request-authority.md) for what an admitted caller can do,
[daemon routing](./daemon-routing.md) for how the gateway picks a daemon, and
[daemon recovery](../sessions/recovery.md) for what happens when the user replaces a daemon.

## The daemon handshake

The daemon requires `daemon.hello` as the first call and accepts one hello per socket. The terminal
client, MCP server and gateway share the daemon client, which waits for a valid hello answer before
exposing the connection to callers.

On TCP, the daemon checks the bearer token before it discloses a version mismatch. On Unix or after
TCP token verification, the daemon checks the raw major before validating the hello fields, so a
missing or different major gets `protocol_mismatch` even with unknown fields. A hello that reaches
the wire protocol check with the wrong number gets `protocol_mismatch`. The daemon returns
`bad_args` if it finds an unknown field during hello schema validation. Keep the hello input strict
because the client learns the daemon's features from the answer and cannot check support before it
sends the hello.

The daemon sends its major and protocol number with a version refusal and then closes the
connection. The client can also report `protocol_mismatch` when it receives an answer in an older
wire format or an answer that fails the hello schema. That error can lack version details. Treat a
reported version as diagnostic context, since sending the server's number would leave the client's
contract unchanged.

Outside a restart, the terminal client accepts a compatible local daemon with a different build. On
a local mismatch, it needs to identify the daemon process before it can offer a restart for the user
to confirm. If the daemon reports a higher major, the terminal client directs the user to update or
reopen it. A remote mismatch fails that connection without falling back to a local daemon.

## The gateway's contract major

Send the program's contract major in `x-atc-major` on every `/rpc` call. An authenticated, decoded
call to a recognized procedure with a missing, malformed or different major gets `protocol_mismatch`
and `gatewayMajor` before the operation runs. MCP clients use MCP's own `initialize` negotiation.
The `/mcp` tools and `/rpc` procedures share the fleet router, so their calls to a daemon use the
same downstream compatibility checks.

The gateway opens its own connection to the selected daemon. It checks the build in the daemon's
hello answer. The gateway reports a handshake mismatch as `daemon_unavailable` and shows
`mismatched` in daemon status results. It warns once per connection when the build has no readable
version or a matching daemon lacks known features, and keeps that daemon available.

## Feature checks on calls

The client keeps the daemon's feature names with the connection and reads them again on reconnect.
An omitted feature list means the daemon advertises zero features. Ordinary request schemas can
discard unknown fields, so a sender that relies on a new field can otherwise get a successful answer
for the old behavior. For daemon calls that follow hello, map new optional fields that change
behavior to features the daemon advertises. If a call supplies a mapped field and the daemon lacks
its feature, the shared daemon client returns `feature_missing` before sending the call. That check
also covers calls forwarded by the gateway. If a request passes the access checks and calls a
procedure the daemon does not serve, the daemon answers `unknown_method` and keeps the connection
usable.

Omit a feature field only when the old behavior is safe for that call. When initializing its
terminal stream, the terminal client asks for full replay if the daemon advertises it and uses
screen replay otherwise. A remote terminal connection that asks for a narrower viewing principal
requires the daemon to confirm `daemon.hello.viewer` before the terminal client uses it. An older
daemon that silently drops the viewer field could otherwise send output from the principal's wider
view. See [terminal attachment](../sessions/terminal-attachment.md) for how the client rebuilds the
screen.

## Published contract changes

Keep existing requests valid and make new answer fields optional, since an older server can still
answer a newer client. Readers need to tolerate additions too. The daemon client skips unknown event
kinds in its live subscription. The fleet router preserves extra fields and accepts new string enum
values when it checks answers across releases. It still rejects answers that fail its shape checks,
so a missing required field or a wrong field type can surface as `internal`.

`bun run check:contract-compat` compares the JSON Schemas it can read for published daemon, fleet
and clone mirror procedures and daemon events against the latest full atc release tag in the clone.
It reads the baseline with the dependencies that release pinned. The check flags changes such as
removed procedures, narrowed inputs and newly required fields unless the pull request title or a
commit since the baseline marks a breaking change. When the check treats a new optional input field
as additive, give a feature entry or a written reason why ignoring it leaves behavior unchanged. A
new input field in the strict hello is itself breaking. Review changes to behavior separately, since
the schema comparison cannot see what a call does with a valid input.

`bun run check:contract` compares the emitted TypeScript declarations for `@atcx/contract` and
`@atcx/client` with their committed snapshots. This catches changes to the types programs build
against even when the wire schemas stay the same. A pull request that changes either snapshot needs
`!` in its Conventional Commit title so the release raises the major.
