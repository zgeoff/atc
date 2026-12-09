# gateway-routing

atc-gateway is a separate binary that serves the MCP tools of several daemons over HTTP. It reaches
each daemon over the daemon's TCP listener with that daemon's token, and routes each tool call to
the daemon that owns the session. A daemon refuses a gateway with the wrong token.

## Sub-features

- Routing: a call through the gateway lists the sessions of each daemon it reaches, and names each
  daemon with its state in `structuredContent.daemons`. The run's gateway names its one daemon
  `verify`.
- Wrong token: the daemon refuses the handshake, and logs the refusal. A list through that gateway
  gives no sessions and the daemon's state `unauthorized`; a call that acts, such as a spawn, fails
  with `daemon_unauthorized`.
- Deployed gateway: the `prod` target reads the gateway that atc runs for real, with a client that
  holds only the `read` scope.

## How a user reaches it

- An MCP client pointed at the gateway's `/mcp`, signed in as one of its clients.

## How to drive it

On `local`, list through both gateways, then read the daemon's refused handshakes:

```wringer
bun verify action spawn-session --name wv-gateway
bun verify mcp call atc_sessions_list --server gateway
bun verify mcp call atc_sessions_list --server gateway-wrong
bun verify handshake-refusals
```

On `prod`, attach as the conventions say, run `bun verify doctor`, then list the sessions. Get one
of them with `atc_session_get` and `{"session":"<id>"}`, an id from the list:

```wringer
bun verify mcp call atc_sessions_list --server gateway --target prod
```

## Gotchas

- `handshake-refusals` reads the `daemon` stream from the mark of `use --feature`, and waits up to 5
  seconds for a refusal before it returns none.
- On `prod`, `doctor` runs `mcp-door` and `mcp-sign-in`. When `mcp-sign-in` says the server has no
  service clients with secrets, the gateway holds no digest for the read client; `invalid_client`
  means it holds another digest, or the secret came from another 1Password item.
- On `prod`, a daemon whose state is not `up` refuses the read client: report its name and state.
