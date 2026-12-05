# The MCP servers

atc serves its fleet as MCP tools, so an agent can spawn, drive and read other agents. Two servers
share one dispatcher and one tool set: `atc mcp`, a stdio server an agent CLI starts, and
`atc mcp --http`, which serves the same tools over streamable HTTP behind OAuth to a hosted
assistant. Each server is a client of the daemon. Each tool calls the fleet router in process, and
the router checks the caller's scopes and sends one daemon request per procedure
([the typed fleet API](./fleet-api.md)). atc-gateway serves the same tools, plus a daemons tool, for
several daemons ([the gateway](./gateway.md)).

For how a remote client gets a grant, read [OAuth](./oauth.md). To run the HTTP server, follow the
[remote MCP guide](../../guides/remote-mcp.md).

## Tools

A tool's name is `atc_<noun>_<verb>`, where the noun is the channel the tool reaches, such as
`atc_terminal_type` or `atc_message_send`. Each tool declares, beside its input schema:

- **Safety annotations**, which the tool listing returns. A read tool is read-only. A tool that can
  end a session or a headless turn, type into a session, or withdraw a host's grant is destructive.
  A tool that starts an agent or puts text in front of one is open-world, because the agent acts on
  that text outside atc's control.
- **One grant scope** out of `read`, `message`, `spawn`, `kill` and `transcript`, which groups the
  tool by the access it needs ([scopes](#scopes)).

A tool result holds its output as text, and a result that is data also holds it as structured
content with an output schema. Both servers run on the MCP TypeScript SDK, so they speak each
protocol revision the SDK supports and check each call's arguments against the tool's input schema
before the tool runs. Follow the `tool-contract` skill to name and describe a tool.

A failed call returns `isError: true` with the error as text, and a daemon error also as structured
content `{ code, problem? }`: `code` is the atc error code, and `problem` is present only when the
error's `data.problem` is a string, such as `host_asleep` under `unsupported_operation`. No other
field of the error's data passes, because it can describe sessions or targets outside the caller's
reach. The SDK skips the output schema for an error result, so this shape needs no schema. The
server describes it once, in the `instructions` it sends in the handshake. An error with no atc
code, such as an argument the input schema refuses, has text alone.

A server lists every tool and every input but the gateway's own, because the daemon it reaches
passed a handshake on the same major version ([the protocol](../protocol/protocol.md#versions)).
Only the gateway adds the daemons tool and the inputs that name a daemon.

## Scopes

A grant holds one or more of five scopes, and each tool needs exactly one of them, with the one
exception for a session's own atc access below:

- `read` reads the fleet, a session, its terminal, its transcript and the event feed, and changes
  nothing.
- `message` instructs a session's agent, and also renames, pins, detaches and marks a session read.
  Those session changes alter how atc lists and labels a session, and none of them reaches its
  terminal or ends it, so they need no more access than a message does.
- `spawn` starts a session or a terminal for a session that has none, types into one, answers a menu
  in one, adds to a session's record scope, and rebinds a host's runtime auth. Typing into a
  terminal takes `spawn`, because a line typed into a session can do anything a new session can.
  Answering a menu takes the same scope as typing, because an option such as trusting a folder or
  allowing a command gives the agent as much as a typed line does. Adding to a session's record
  scope and rebinding a host take `spawn` too, because each widens what a session may touch. A
  session's own atc access differs for one tool: it needs `kill` to add to a record scope, because
  an agent that holds the access acts with no person in the loop, where an MCP client's token
  belongs to a person who approved it
  ([a session's atc access](../protocol/principals.md#a-sessions-atc-access)). The daemon opens a
  rebind to its owner only, so a remote client that holds `spawn` still gets `unauthorized`
  ([runtime auth](../execution/runtime-auth.md#revoke-and-rebind)).
- `kill` stops or forgets a session. A tool atc does not know needs `kill`, the strictest.
- `transcript` reads a session's whole log: every message in full, with each tool use and result,
  the thinking and the subagents' conversations, and exports the raw log files. A log holds whatever
  the agent read or printed, secrets included, and atc scrubs nothing from it, so the scope is the
  control. A summary read of the transcript stays under `read`. No older grant carries `transcript`,
  and a session's atc access holds it only when its spawner holds it. The owner holds it, and grants
  it to a service principal only when that service needs whole logs.

`atc_transcript_read` takes `read` for its summary detail. Its `full` detail takes `transcript` and
no other scope, so a token with `transcript` alone reads in full, and a token without it gets
`insufficient_scope` for a full read and keeps the summary. A test compares this table with the tool
definitions, so a tool added without a row fails it:

| Tool                      | Scope        |
| ------------------------- | ------------ |
| `atc_sessions_list`       | `read`       |
| `atc_session_get`         | `read`       |
| `atc_terminal_read`       | `read`       |
| `atc_transcript_read`     | `read`       |
| `atc_session_export`      | `transcript` |
| `atc_events_read`         | `read`       |
| `atc_message_get`         | `read`       |
| `atc_recent_dirs_list`    | `read`       |
| `atc_spawn_options_get`   | `read`       |
| `atc_daemons_list`        | `read`       |
| `atc_message_send`        | `message`    |
| `atc_session_update`      | `message`    |
| `atc_session_mark_read`   | `message`    |
| `atc_session_spawn`       | `spawn`      |
| `atc_terminal_type`       | `spawn`      |
| `atc_terminal_choose`     | `spawn`      |
| `atc_session_scope_add`   | `spawn`      |
| `atc_session_adopt`       | `spawn`      |
| `atc_session_auth_rebind` | `spawn`      |
| `atc_session_stop`        | `kill`       |
| `atc_session_forget`      | `kill`       |

## The stdio server

`atc mcp` boots the daemon when none answers, and serves every grant scope to its caller, since the
caller is an agent the owner started. A session's own atc access, below, is the exception. Started
inside a session, it reads that session's id from its environment and hands it to the daemon in its
handshake, so a spawn makes a sub-session of the caller
([sessions](../daemon/sessions.md#sub-sessions)) and a message is from that session. Started outside
every session, its messages are from the owner. When the calling session is gone, a spawn falls back
to a top-level session. The fallback has different params from the call, so it runs under an
idempotency key derived from the caller's, and a retry derives the same key.

Inside a remote session, `atc mcp` connects through the session's bridge socket and never boots a
daemon. The daemon serves it with the atc access the session's spawn granted, so it reaches only
what that access reaches ([principals](../protocol/principals.md#a-sessions-atc-access)).

`atc mcp` answers the MCP initialize before it reaches any daemon, and it boots or joins one when
the first tool list or tool call opens a connection. Claude Code fails a server that misses its
connect deadline and never retries it, so the deadline never waits on a daemon. A guest's Claude
that runs the atc MCP server starts with a longer connect deadline than Claude's default, because a
guest's first start can stall Claude past the default. A settings env block that sets `MCP_TIMEOUT`
keeps its own value.

With `--daemon <name>`, `atc mcp` calls a daemon from the config's `daemons` key over that daemon's
TCP listener, as the principal the entry names
([remote daemons](../../guides/configuration.md#remote-daemons)). It never boots or joins the local
daemon, and never uses a session's bridge socket. It claims no session, because the session it runs
inside lives on the local daemon, so a spawn through it makes a top-level session on the named
daemon, and the named daemon labels its messages as from the connector of the entry's principal.

## Remote callers

`atc mcp --http` checks a bearer token on every request and runs only the tools its grant's scopes
allow. The tool listing returns every tool whatever the token holds, and a call outside the token's
scopes gets HTTP 403 with `insufficient_scope` and the missing scope, so a client learns what to ask
for. A token without `read` gets tool descriptions that list no agent, since listing agents is a
read.

Every daemon request a remote call makes acts as the OAuth client's id, so the daemon limits it to
the targets the config's `principals` key grants that client
([principals](../protocol/principals.md)), and carries the client's name beside the id, so the
daemon labels a message from the client with that name and the kind `connector`
([messages](../protocol/messages.md#who-a-message-is-from)).

With `--daemon <name>`, each request acts as the OAuth client's id on a connection that acts as the
entry's principal, so the named daemon narrows it to the targets both may use. That daemon refuses a
request whose principal its own `principals` key does not list, so its config must list every client
that connects. The server rewrites that refusal to name the client's principal and the daemon. The
daemon keeps every idempotency key of a connection under the connection's principal, so the server
derives each key a client passes from the client's id and the key, and two clients that pick the
same key never share it.

A live terminal opens its own connection as the entry's principal and binds the viewer's principal
to it ([the TCP listener](../protocol/principals.md#the-tcp-listener)), so the named daemon sends
that connection only the events and output of sessions that both may see. Each request on it acts as
the viewer, so the terminal follows the same scope as the viewer's tool requests. The server refuses
the terminal, naming the daemon, when the daemon's handshake answer lacks the viewer feature. A
viewer with an owner token from `--token-file` watches as the entry's principal alone, because no
connection over TCP acts as the daemon's owner.

A remote client can also subscribe to the fleet's events by webhook, so atc wakes it instead of it
polling the event feed ([MCP Events](./mcp-events.md)).

## Reconnecting

Both servers reconnect to the daemon on the next request after a restart, so an agent never restarts
its MCP server. The stdio server reconnects to the socket of the daemon it booted or joined at
start, or to the listener of the daemon `--daemon` names. A call in flight at that moment is retried
once on the fresh connection only when a retry cannot double its effect:

- A read-only call is retried.
- A spawn or a message is retried. The server sends the call under a key, the one the caller passed
  or one it mints, and resends it unchanged under the same key
  ([idempotency](../protocol/idempotency.md)).
- Any other call fails, because it must not run twice.

The resend goes out unchanged, not as replay-only, because the socket leads to a daemon on the same
state directory. Its ledger claims a key before the effect starts and keeps a completed key far
longer than a reconnect takes, so the daemon replays a call it got and runs a call it never got
once. A replay-only resend would fail that second call. atc-gateway resends as replay-only
([the gateway](./gateway.md#lost-answers)).

## Reading notes and answers

The events tool returns notes among the fleet's other events, each with its whole text, and each
answered message's event with the whole answer, so a coordinator catches up on its messages without
one read per message. The tool reads each text from the trail by its event's cursor. Notes and
answers share one page bound on the total text a page holds and on the time it spends reading. The
page stops before the first note or answer that does not fit, so the next call starts at that event
and every page holds at least its first. The result marks a text it could not read: one whose daemon
kept only its preview, such as an answer stored before the trail kept whole answers, one whose read
failed, and, under atc-gateway, the daemons that did not answer, each of which keeps its place in
the cursor. A caller that wants previews only asks for them and skips the reads.
