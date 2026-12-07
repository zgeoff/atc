# The client protocol

Every atc client talks to the daemon in one dialect: oRPC peer messages, one JSON message per line,
in UTF-8, over the daemon's unix socket or its TCP listener. A connection opens with a handshake,
then carries requests, one response per request, and the event stream the client subscribes to.
Client and daemon talk when their major versions match, and a peer never breaks on a field or an
event kind it does not know.

For who a request acts as, see [principals](./principals.md). For retrying a spawn or a message, see
[idempotency](./idempotency.md). For the inbox, see [messages](./messages.md). For the event trail
and the events socket, see [events](./events.md).

## Why JSON lines

The protocol has no binary frame. The pseudo-terminal library delivers output as decoded strings, so
byte-level transparency is gone before the protocol sees the data, and binary framing would buy size
but no fidelity. One dialect also serves every peer: the session helpers, the MCP tools and the
Agent SDK all speak JSON.

## Messages

The daemon's procedures and their schemas come from one oRPC contract in the
[published contract package](./contract.md), and the client and the daemon both build on it. A
procedure is named `noun.verb`, and a request names it as a path, so `session.spawn` travels as
`/session/spawn`:

```jsonc
// request (client to daemon): the client picks a message id
{ "id": "7", "kind": "request", "json": { "url": "/session/spawn", "body": { "json": { "cwd": "/x", "name": "auth-bug" } } } }

// response (daemon to client): exactly one per request, under the request's id
{ "id": "7", "kind": "response", "json": { "body": { "json": { "session": { "id": "s7-m4x2p" } } } } }
{ "id": "7", "kind": "response", "json": { "status": 500, "body": { "json": { "defined": true, "code": "no_such_session", "message": "…" } } } }
```

Each message holds its id, its `kind` and its content under `json`. Besides `request` and
`response`, the kinds are `event-stream`, which carries one item of a stream under the id of the
request that opened it, and `cancel`, which a client sends to end a request or a stream. The daemon
matches a request's path to a procedure exactly as written. Send a request with no `method`, or with
`POST`, and put its input in `body`. The daemon answers `unknown_method` to a request whose `method`
is `GET`, `HEAD` or `OPTIONS`. A response with no `status` succeeded, and a response that holds an
atc error code carries status 500.

Events are `PascalCase`, and the MCP tools map procedure and event names onto their own
mechanically. Every code is in the protocol module's error list.

The daemon runs each request on its own, so responses can arrive in another order than their
requests, and a client matches each response to its request by message id. Only the responses can
come out of order: one socket carries one ordered stream, so input, resize and output stay in order
by construction. A state-changing request always gets a response while its connection lasts, but a
client need not wait for one, as the TUI does not for keystrokes.

## Errors

An error holds a code from a closed list that grows by addition, a human message, and optional
`data` whose fields the code defines. The rules exist so additive evolution never breaks a peer:

- An unknown procedure is an `unknown_method` error, never a disconnect.
- A request whose input fails its procedure's schema is a `bad_args` error with the first issue's
  message.
- An answer that fails its procedure's schema is an `internal` error, so a client never reads an
  answer outside the contract.
- Every field a peer does not know is ignored, in any message but the hello (see the next section).
- A peer decodes an error code it does not know as `internal` and keeps the message.

A line that is not a peer message, or that is longer than the line cap, comes from a buggy or
hostile peer, since the transport guarantees byte integrity. The daemon closes the connection
without an answer rather than scan for the next good line, and it enforces the cap before it buffers
a line.

A client from a major version that wrote its messages in another shape never reaches the version
check of the hello. Its first line is not a peer message, so the daemon closes the connection
instead of answering `protocol_mismatch` ([Versions](#versions)). When the first line on the unix
socket is not a peer message, the daemon logs that the client is likely older than the daemon.

## The handshake

The first request on a connection must be `daemon.hello`. The hello carries the client's build, its
major version, its protocol number and its credential, which is `none` on the unix socket and a
bearer token on the TCP listener ([principals](./principals.md#the-tcp-listener)). A client started
inside a session also sends that session's id, which the daemon uses to stop a session from widening
its own record. On the unix socket the daemon reads the caller's session from the kernel instead,
where the platform allows it, and refuses a hello whose session differs
([session record](../execution/session-record.md#who-may-change-the-record)).

The hello is a strict object, so the daemon refuses a field it does not know with `bad_args`. A
client learns the daemon's features only from the hello answer, so it cannot check a hello field
first, and a daemon that dropped the field in silence would leave the client acting on a connection
that differs from the one it asked for.

The daemon checks `major` before anything else in the hello, except the bearer token over TCP. On
the unix socket it reads `major` from the raw params before it parses them against the schema, so an
older client that sends a field the schema lacks still gets `protocol_mismatch`, never `bad_args`.
Over TCP it checks the bearer token first and `major` second, so a peer with no valid token learns
nothing, the major version included.

The answer holds the daemon's build, its line limits, how long it keeps a completed idempotency key,
the last agent the owner spawned, and the daemon id. The daemon mints that id into its store the
first time it opens it, so the id stays the same across restarts, and every session descriptor holds
a locator of the daemon id and the session's target, so a client routing across several daemons
knows where a session lives.

The answer also holds the peer session: the session that the daemon found from the kernel's pid for
the connecting process, or null when the process runs inside no session, on the TCP listener, and
where the platform gives no pid. The daemon never fills it from the session a hello gives, so a
client learns which session it runs in from the kernel and not from a variable that any process can
set.

The answer lists the daemon's features too: the capabilities a release added within its major
version, which a client outside the repo reads to learn what an older daemon lacks
([the published contract](./contract.md#checking-a-daemon)).

A connection takes one handshake, because a second could change the principal under the connection's
attachments. A second hello gets `unauthorized`, and the connection stays open with the identity the
first one gave.

## Connection lifecycle

A connection moves through these states, and only an open connection runs requests and receives
events:

```mermaid
stateDiagram-v2
  [*] --> awaiting
  awaiting --> checking: hello
  awaiting --> refusing: any other request
  checking --> open: hello accepted
  checking --> refusing: hello refused
  refusing --> closing: refusal written
  awaiting --> closing: end
  checking --> closing: end
  open --> closing: end
  closing --> closed
  closed --> [*]
```

- **Awaiting the handshake.** A request other than the hello gets `unauthorized` and refuses the
  connection.
- **Checking.** The daemon checks the hello's token on the TCP listener first, then its major
  version, then its principal, its session and its protocol number. A request that arrives meanwhile
  waits and runs once the hello passes. One exception: on the TCP listener, a line that arrives
  while the daemon checks the token records `unexpected_line` and ends the connection with no
  answer.
- **Open.** Requests run, and the event subscription delivers.
- **Refusing.** The daemon writes the refusal whole before it ends the socket, so the client reads
  why it was refused. A request queued behind the refused hello gets `unauthorized`.
- **Closing and closed.** The socket ends, and the daemon answers nothing more.

Every change to the fleet is an explicit request: detach, kill, quit. The daemon never infers one
from a connection closing, and a dropped connection means only that the daemon detaches that
connection's attachments and its message tap. A client whose connection drops rejects every request
still waiting for a response, and decides for itself whether to resend it.

## Versions

A client and a daemon talk when their major versions match, whatever their minor versions. The major
version is the first number of atc's version, which `CONTRACT_VERSION` in `@atcx/contract` holds.
Each client sends its major version in the hello as `major`, and the daemon accepts the hello when
`major` equals the major version of its own `CONTRACT_VERSION`. A hello with another major version,
or with none, gets `protocol_mismatch`. The error holds both builds, and its data holds the daemon's
major version as `daemonMajor` and its protocol number as `daemonProtocol`. A client reads
`daemonMajor` to decide which side is older, and treats a refusal without it as one from a daemon of
an older release. For how each client handles it, see
[the daemon](../daemon/daemon.md#builds-and-major-versions).

Inside one major version every change to a procedure, an input field, an answer field or an event is
additive, and `bun run check:contract-compat` fails a pull request that is not. A peer ignores an
answer field it does not know, a client skips an event kind it does not know, and the daemon drops a
field it does not know from the top level of any call but the hello. A new input field that changes
what a call does needs a feature in the hello answer, so the client library checks the daemon's
features before it sends the field ([the published contract](./contract.md#checking-a-daemon)). The
MCP server offers every tool and input whatever the daemon serves. When a call needs a feature the
daemon lacks, the client library fails it with `feature_missing` and sends nothing.

The hello also carries a protocol number, `PROTOCOL_V`. It stays 16 until the next major release
drops it, and the daemon refuses a hello that holds another number. Each event carries the protocol
number as `version`. A daemon from before the major check speaks protocol 14 and refuses every hello
that holds 16, so a current client never reaches one.

## Events

A client receives events through one `events.subscribe` request, which the daemon answers with a
stream that lasts as long as the connection. The daemon collects a connection's events from its
handshake on into a bounded backlog, so a subscription sent right after the hello misses none while
the backlog holds them. A backlog that fills before the subscription comes is dropped, and the
connection then receives only the events after its subscription. A connection takes one subscription
at a time.

The daemon broadcasts lifecycle and state events to every connection in their reach: sessions added,
removed, renamed and resized, state changes, attaches and detaches, notes, message status changes,
and permission prompts. Each event that concerns a session carries the full session descriptor, the
same shape a session listing returns, so a client decodes every event through one path. The
descriptor's `lifecycle` carries `endConfirmed` only when its `harness` is `exited`: `false` while
the daemon has not seen the agent exit, `true` after an exit it saw
([lifecycle layers](../daemon/sessions.md#lifecycle-layers)). A client must accept a `lifecycle`
with and without it. Two kinds of event go only to some connections: a session's output goes only to
the clients attached to it, and inbox events go only to the session's message tap
([messages](./messages.md#the-tap)). A connection that acts as a principal reaches only the sessions
on the targets that principal may use, and an owner's connection reaches every session.

A permission prompt broadcasts with a flag that is true when a client can answer it through the
protocol. Every prompt from a terminal session carries false, because the agent takes its answer as
keys in its terminal. A session that takes a structured answer raises the same event with the flag
set, and the first answer wins: it broadcasts the resolution, so every client dismisses its prompt,
and later answers get `already_answered`.
