# Running atc-gateway

atc-gateway serves atc's MCP tools for several daemons through one OAuth connector. Each daemon runs
a TCP listener for the gateway, and the gateway routes each tool call to one of them. For how it
routes, see [the gateway](../architecture/remote/gateway.md).

## The daemon listener

Start each daemon the gateway reaches with a listener and a token file:

```bash
atc daemon --listen <tailnet_address>:8415 --token-file ~/.config/atc/daemon-token
```

`--listen` takes only a loopback address or a tailnet address, written as an IP literal, such as
`100.64.0.7:8415` or `[fd7a:115c:a1e4::7]:8415`. Port `0` takes a free port, and `daemon.json` in
the state directory holds the port the listener bound. The token file holds one or two tokens, one
per line, each at least 32 bytes. Make the file yours and private with `chmod 600 <token_file>`: the
daemon refuses to start with a file that its group or any other user can open. Under systemd, supply
the file with `LoadCredential=` and point `--token-file` at
`$CREDENTIALS_DIRECTORY/<credential_name>`.

Run `atc daemon id` on the daemon's host to print its daemon ID for the registry.

### Rotating a token

1. Add the new token as a second line, then send the daemon `SIGHUP`.
2. Give the gateway the new token and restart it.
3. Remove the old token from the file.
4. Send `SIGHUP` again. The daemon closes every connection that used the old token.

When a reload finds an invalid file, the daemon refuses every handshake until a reload succeeds, and
logs the reason to stderr.

### Listener log lines

The listener logs to stderr, one `key=value` line per event, for a journal alert to match:

```text
atc tcp event=listening host=127.0.0.1 port=8415
atc tcp event=handshake_refused peer=100.64.0.7 reason=unauthorized count=1
atc tcp event=principal_refused peer=100.64.0.7 principal=unlisted count=1
atc tcp event=refused peer=overflow count=1
atc log dropped=212
```

The `reason` is one of `missing_token`, `unauthorized`, `delay_cap_full`, `closed_during_delay`,
`unexpected_line` and `line_too_long`. The first refusal of one kind from one peer logs at once, and
later ones within a minute are counted onto the next line, so the counts sum to every refusal. Past
the number of peers the daemon tracks, refusals count as `peer=overflow`. `atc log dropped=N` counts
the lines lost while stderr took no more.

## The registry

In the registry file, list each daemon by name with its TCP address and its daemon ID, and name the
daemon that gets a spawn without one:

```json
{
  "daemons": { "cloud": { "address": "100.64.0.7:8415", "daemonID": "<daemon_id>" } },
  "defaultDaemon": "cloud"
}
```

`GATEWAY_REGISTRY_SCHEMA` in [`@atcx/contract`](../../packages/contract/README.md) holds the file's
rules: the form of a daemon name, an address and a daemon ID, and the most daemons a registry lists.
A deploy tool can check a registry against it before the gateway starts.

The gateway reads each daemon's token from `ATC_GATEWAY_TOKEN_<NAME>`, the name upper-cased with `-`
as `_`, such as `ATC_GATEWAY_TOKEN_CLOUD`. A registry that cannot be read or parsed, or a daemon
without its token, makes the gateway print each problem and exit 1.

Give each daemon a `principals` entry for every OAuth client the gateway serves, with the targets
that client may use ([configuration](./configuration/principals.md)).

## Serving

```bash
atc-gateway serve --host 0.0.0.0 --port 8414 --public-url https://atc.example.com --registry /etc/atc-gateway/registry.json --state-dir /var/lib/atc-gateway
```

| Flag                     | Value                                                                                           | Default                  |
| ------------------------ | ----------------------------------------------------------------------------------------------- | ------------------------ |
| `--host`                 | the address to bind                                                                             | `127.0.0.1`              |
| `--port`                 | the port to listen on; `0` for a free port                                                      | `8414`                   |
| `--public-url`           | the origin clients reach; the resource is `<origin>/mcp`                                        | required                 |
| `--registry`             | the registry file                                                                               | required                 |
| `--state-dir`            | the directory for `gateway.db` and `mcp-auth.db`                                                | `$ATC_GATEWAY_STATE_DIR` |
| `--trust-forwarded-from` | a proxy address whose `CF-Connecting-IP` header security events mark `trusted`; repeat for more | none                     |
| `--service-token-file`   | a [service token file](#service-tokens) that `/mcp` accepts beside OAuth tokens                 | none                     |

The gateway speaks plain HTTP: set `--public-url` to the https origin clients use, and it enables no
TLS. A host other than loopback, as in this example, needs an https public URL and a TLS-terminating
proxy or tunnel in front of the gateway. The gateway prints the same startup line as
`atc mcp --http`, with `atc-gateway:` in place of `atc mcp --http:`. Without a state directory it
exits 1, since it has no default under a home directory. It also exits 1 before it opens a database
when two `--state-dir` flags disagree, when a flag it does not know appears, or when a flag's
separate value is missing or starts with `-`; write such a value as `--<flag>=<value>`.

`/healthz` and `/readyz` return 200 for a request whose `Host` header is the public URL's host, and
403 for any other host, so an orchestrator's probe sets that header. Request lines and
`atc security` events for sign-ins and refused tokens go to stderr. Match the events by their prefix
in a log shipper ([security events](../architecture/remote/oauth.md#security-events)). No line holds
a value that signs in. SIGTERM stops the gateway and exits 0.

## Service tokens

A service in the same cluster that cannot sign in with a browser calls `/mcp` with a fixed bearer
token. Write the tokens to a JSON file and pass it with `--service-token-file`:

```json
{
  "resource": "https://atc.example.com/mcp",
  "clients": {
    "ci-bot": { "scopes": ["read", "message"], "tokens": ["atcs_<32 or more characters>"] },
    "deploy-bot": { "scopes": ["read"], "secretDigests": ["<64 lowercase hex characters>"] }
  }
}
```

- `resource` is `<public URL>/mcp`. The gateway exits 1 at start when it differs from the resource
  it serves.
- Each client name matches `[a-z][a-z0-9-]{0,31}`. Give `scopes` at least one of `read`, `message`,
  `spawn`, `kill` and `transcript`. Grant `transcript` only to a client that needs whole session
  logs, since a log holds whatever the agent read or printed.
- `tokens` holds one or two tokens. Each is `atcs_` followed by 32 or more of `A-Z`, `a-z`, `0-9`,
  `_` and `-`. A token appears once in the file.
- `secretDigests` holds one or two digests. A client with a digest signs in with the OAuth
  `client_credentials` grant, described below.
- Each client holds `tokens`, `secretDigests`, or both.
- The file belongs to the user who runs the gateway, with mode 600.

The gateway exits 1 at start for any fault, and the message names the fault and never prints a
token.

To reload the file with no restart, send the gateway SIGHUP. When the file fails to load, the
gateway prints `atc-gateway: --service-token-file: <reason>` to stderr and keeps the file it had. To
rotate a token or a digest, add the new one beside the old, send SIGHUP, move the service to the new
one, then remove the old one and send SIGHUP again.

### Secrets for client_credentials

Run `atc mcp service-secret` to print a new secret and its digest. The secret goes to stdout and
appears only then, so copy it to the service's own secret store. Put the digest in the client's
`secretDigests`, then send SIGHUP. Have the service send its client ID `service:<name>` and the
secret in a `client_secret_basic` header, with `grant_type=client_credentials`, to
`<public URL>/oauth2/token`. It gets an access token that lasts 600 seconds and holds the client's
scopes, and it sends that token as the bearer on `/mcp`. A digest that a SIGHUP dropped gets
`invalid_client` on the next token request. When the new file holds no digest at all, the token
endpoint answers `400 unsupported_grant_type` instead, because the server then has no service client
with a secret.

Have the service send the header `Authorization: Bearer <token>` and the public `Host` header. Its
principal ID is `service:<name>`; list that ID under the daemon's
[`principals`](./configuration/principals.md) key to give it targets. For how the gateway checks the
token, see the [architecture doc](../architecture/remote/oauth.md#service-tokens).

## Clients

Manage the gateway's clients with the same binary, in the same state directory, while it runs:

```bash
atc-gateway clients add Claude --redirect-uri https://claude.ai/api/mcp/auth_callback --state-dir /var/lib/atc-gateway
atc-gateway clients list --state-dir /var/lib/atc-gateway
atc-gateway clients remove <client_id> --state-dir /var/lib/atc-gateway
```

Enroll and manage your passkeys the same way, then approve each connection as the
[remote MCP guide](./remote-mcp.md#approving-a-connection) describes:

```bash
atc-gateway passkeys enroll --state-dir /var/lib/atc-gateway
atc-gateway passkeys list --state-dir /var/lib/atc-gateway
atc-gateway passkeys remove <passkey_id> --state-dir /var/lib/atc-gateway
atc-gateway passkeys enroll --reset --state-dir /var/lib/atc-gateway
```

Run these as the user that owns the state directory. `--reset` is the recovery after losing every
passkey, as the [remote MCP guide](./remote-mcp.md#recovering-from-a-lost-passkey) describes.

Give each grant to a connector, never to a session: approve a connection only for an app you
connected yourself, such as a chat client, and never for a token an atc session asks for. Each grant
needs your passkey sign-in in a browser, so a session cannot get one by itself, and atc does not
check this rule in code. A session that holds a connector's token acts with that connector's reach
and sends messages under its name.
