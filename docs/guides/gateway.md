# Deploying atc-gateway

To reach several atc daemons through one HTTPS origin, install atc-gateway on a Linux x64 host.
Point assistant connectors at `/mcp` on the gateway. Give typed programs the same origin for calls
to `/rpc`. See [daemon routing](../architecture/requests/daemon-routing.md) for how the gateway
picks a daemon.

## The daemon listener

1. On each daemon host, create a token file owned by the daemon user with mode `600`. Start with one
   random token of at least 32 bytes on its own line. Keep a copy in the gateway's secret store.
2. Add the listener and token file to the command that starts the daemon. Use the host's tailnet IP
   for a gateway on another machine, or a loopback IP on the same machine.

   ```bash
   atc daemon --listen 100.64.0.7:8415 --token-file ~/.config/atc/daemon-token
   ```

   Check stderr for `atc tcp event=listening`. If the daemon refuses to start, check the file's
   owner and permissions and use an IP literal for `--listen`.

   Under systemd, you can use `LoadCredential=` to load the token file. Pass `%d/daemon-token` as
   the token path in `ExecStart=`. To rotate the token with `SIGHUP`, use an owner-only file. The
   running daemon must be able to reread the file after you update it. To apply changes to a loaded
   credential, restart the service after updating its source. See
   [systemd credentials](https://www.freedesktop.org/software/systemd/man/latest/systemd.exec.html#Credentials).

3. Run `atc daemon id` on each host as the daemon user, with the daemon's state directory. Keep the
   IDs for the registry.

## The registry

1. On the gateway host, write `/etc/atc-gateway/registry.json`. Replace the address and ID with
   those of your daemon and add an entry for each other daemon. Set `defaultDaemon` to the daemon to
   use when a client spawns a session without naming a daemon.

   ```json
   {
     "daemons": {
       "cloud": { "address": "100.64.0.7:8415", "daemonID": "<daemon_id>" }
     },
     "defaultDaemon": "cloud"
   }
   ```

2. Set `ATC_GATEWAY_TOKEN_CLOUD` in the gateway process's environment to the listener token for
   `cloud`. Set one variable per entry. In the variable name, uppercase the registry name and
   replace hyphens with underscores. The gateway refuses to start if a token is missing.
3. Keep each registry name and daemon ID with the daemon's state. If the gateway reports an identity
   mismatch, run `atc daemon id` on the intended host and check the registry address before changing
   the recorded daemon ID. If you change the registry name or replace the daemon's state, you can
   invalidate clients' saved session IDs. See
   [daemon routing](../architecture/requests/daemon-routing.md#gateway-registry-and-connections).

## Start the gateway

1. Download `atc-gateway-linux-x64` and `SHA256SUMS` from the same atc release. Check the binary
   against its entry in `SHA256SUMS` and install it as `atc-gateway`.
2. Choose the HTTPS origin clients will use. Set up a TLS-terminating proxy or tunnel to forward to
   the gateway's plain HTTP listener and preserve the public `Host` header.
3. Start the gateway behind that proxy. Use a persistent state directory owned by the gateway user.

   ```bash
   atc-gateway serve \
     --host 127.0.0.1 --port 8414 \
     --public-url https://atc.example.com \
     --registry /etc/atc-gateway/registry.json \
     --state-dir /var/lib/atc-gateway
   ```

   Check the gateway's output for the public MCP URL and the address the gateway listens on.

4. Request `https://atc.example.com/readyz` through the proxy. Expect HTTP 200 once the HTTP server
   is ready. For direct GET or HEAD probes to `/healthz` or `/readyz`, send the public URL's host in
   the `Host` header. Expect HTTP 403 if you send a host the gateway does not accept. Connect a
   client and list sessions to see which daemons answered. If a daemon fails to answer, check its
   listener from the gateway host and compare the registry address, daemon ID and token with the
   daemon's settings.

## Connect an assistant

1. As the gateway user, run
   `atc-gateway auth client add <client_name> --redirect-uri <redirect_uri>` with the same
   `--state-dir` you used to start the gateway. Copy the OAuth client ID that the command prints.
2. Add that ID to [`principals`](./remote-mcp.md#grant-connector-access-to-targets) on each daemon
   the connector needs to use. Restart each daemon whose config you changed. Without that entry, the
   daemon refuses the connector's requests.
3. Run `atc-gateway auth passkey enroll` with the same `--state-dir`. Follow
   [passkey enrollment](./remote-mcp.md#enrolling-a-passkey) using the gateway origin. If you lose
   every passkey, run `atc-gateway auth passkey enroll --reset` with that `--state-dir`. See
   [passkey recovery](./remote-mcp.md#recovering-from-a-lost-passkey), and run its passkey commands
   as `atc-gateway auth passkey` with that `--state-dir`. The gateway has no `grant` command. To
   revoke a client's grants, run `atc-gateway auth client remove <client>` with that `--state-dir`,
   then do steps 1, 2 and 4 of this list again with the new client ID.
4. Set the connector URL to `https://atc.example.com/mcp` and use the registered client ID. Use your
   passkey to [approve the connection](./remote-mcp.md#approving-a-connection). Keep the grant with
   the connector because a session holding the token can act under the connector's name.

## Service tokens

1. Create a JSON file owned by the gateway user with mode `600`. Set `resource` to the gateway's
   public MCP URL for every client, including programs that use `/rpc`. Give each client the scopes
   it needs. Grant `transcript` only when the client needs full session logs, and `widen` only when
   it adds worktrees, branches or pull requests to the scope of a session.

   ```json
   {
     "resource": "https://atc.example.com/mcp",
     "clients": {
       "ci-bot": { "scopes": ["read"], "tokens": ["<atcs_token>"] },
       "deploy-bot": { "scopes": ["read"], "secretDigests": ["<sha256_digest>"] }
     }
   }
   ```

   For a fixed bearer token, use a unique token with the prefix `atcs_` followed by at least 32
   random characters from letters, digits, `_` and `-`. For short-lived access tokens, run
   `atc mcp service-secret`, save the secret in the client's secret store, and put the printed
   digest in `secretDigests`.

2. Add `--service-token-file <path>` to the gateway's serve command. If the gateway is running,
   restart it. The gateway refuses to start if the file is invalid or its resource differs from the
   MCP URL.
3. Add `service:<name>` to [`principals`](./remote-mcp.md#grant-connector-access-to-targets) on each
   daemon the service needs to access. Restart each daemon whose config you changed. Give the client
   both the gateway scope for its call and the daemon's grant for the target.
4. If you use a fixed token, send it as `Authorization: Bearer <token>`. If you use a secret,
   exchange it for an access token. Send a form POST to `/oauth2/token` on the public origin with
   `grant_type=client_credentials`. Use `Authorization: Basic` with the client ID and secret. If you
   build the header yourself, form-encode both values, join them with a colon, then base64-encode
   the result. For example, form-encode `service:deploy-bot` as `service%3Adeploy-bot`. Send the
   returned `access_token` as the bearer token. Renew the token before the lifetime in `expires_in`
   ends.
5. For a typed program, call `connectGateway` from `@atcx/client/gateway` with the gateway origin
   and your bearer token. The client sends requests to `/rpc`. Use a token callback if you renew the
   bearer token. Call `session.list({})` with the `read` scope and check which daemons answered. For
   contract versions and fleet events, see
   [API compatibility](../architecture/requests/api-compatibility.md) and
   [event delivery](../architecture/requests/event-delivery.md). For MCP, send the bearer token to
   `/mcp`.

## Rotating a token

Rotate a daemon listener token on both hosts before you remove the old one.

1. Add the new token as a second line in the daemon's token file. Send the daemon `SIGHUP` so it
   accepts both tokens. If the daemon reports an invalid token file, fix the file and reload again.
   The daemon closes authenticated TCP connections and refuses new handshakes until a reload
   succeeds.
2. Set the gateway's environment variable to the new token and restart the gateway. Verify that an
   authorized client can reach that daemon before removing the old token.
3. Remove the old line and send the daemon `SIGHUP` again. The daemon closes connections that used
   the retired token.

Rotate a client credential on the gateway separately.

1. Add a second token or digest alongside the old one in the service token file. Send the gateway
   `SIGHUP`. If the gateway reports an invalid service token file, fix the file and reload again.
   The gateway keeps using the last valid file until the reload succeeds.
2. Switch the service to the new credential. If you use a fixed token, make a request with the new
   token. If you use a secret, request an access token with the new secret and make a request with
   that access token.
3. Remove the old token or digest and send the gateway `SIGHUP` again. The gateway refuses the
   retired fixed token. If you removed only the old digest, the gateway stops issuing access tokens
   for that secret. Access tokens issued before rotation can work until expiry.
