# remote-mcp-http

`atc mcp --http` serves the same fleet tools over HTTP, behind OAuth, so an agent on another machine
can drive the fleet. A service client signs in with its client credentials, and the owner manages
the clients and their grants with `atc clients` and `atc grants`.

## Sub-features

- Door: a request with no token gets a 401, with a `WWW-Authenticate` header that names the server's
  `resource_metadata` URL. That URL answers with the protected resource's metadata.
- Service client sign-in: a client in the config's `principals`, with its secret, gets a token for
  the scopes it holds, and then lists and calls the tools those scopes allow.
- Tools: the same tools as `atc mcp`, such as `atc_sessions_list` and `atc_session_spawn`. The run's
  client holds the `read`, `message`, `spawn` and `kill` scopes on the `local` target.
- Clients: `atc clients` lists the OAuth clients, `atc clients add <name> --redirect-uri <uri>` adds
  one and prints its id, and `atc clients remove <client>` removes it and its grants.
- Grants: `atc grants` lists the grants that clients hold, and `--revoke=<id>` revokes one.
- Owner sign-in in a browser, with a passkey. Can't be driven: no command drives a browser or an
  authenticator.

## How a user reaches it

- An MCP client pointed at `<origin>/mcp`, such as a Claude session on another machine.
- `atc clients`, `atc grants` and `atc passkeys` in a shell on the daemon's host.

## How to drive it

Knock on the door with no token, then call through the signed-in `remote` server:

```wringer
bun verify action spawn-session --name wv-remote
bun verify http request --method POST --path /mcp --body '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
bun verify http request --path /.well-known/oauth-protected-resource/mcp
bun verify mcp tools --server remote
bun verify mcp call atc_sessions_list --server remote
bun verify cli run -- clients add wv-client --redirect-uri http://127.0.0.1:9/cb
bun verify cli run -- clients
bun verify cli run -- grants
```

Remove the client you added with `bun verify cli run -- clients remove <client id>`, using the id
that `clients add` printed.

## Gotchas

- `http request` sends no token, and gives `ok: true` on a 401: read `data.status`.
- The service client's sign-in grants no row in `atc grants`, which lists only the grants an owner
  approved for an OAuth client.
