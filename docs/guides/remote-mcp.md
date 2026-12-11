# Remote MCP

Connect a hosted assistant such as ChatGPT or Claude to your atc sessions with `atc mcp --http`.
Put the HTTP server behind an HTTPS proxy or tunnel. Enroll a passkey, then choose the connector's
OAuth scopes and approve the connection in your browser. Set the connector's allowed targets in the
daemon config. See [how atc checks and forwards HTTP requests](../architecture/access/request-authority.md#http-grants-and-forwarding).

## Start the MCP server

1. Route your HTTPS hostname through a TLS-terminating proxy or tunnel to
   `http://127.0.0.1:8414`. Forward the whole origin for OAuth discovery and sign-in. For a
   client on your tailnet, you can use `tailscale serve`.
2. Start the server on the atc host with the public origin.

   ```bash
   atc mcp --http --public-url https://<public_host>
   ```

   Check the public MCP URL and local listener address in the serving line.
3. Open `https://<public_host>/enroll` in your browser. Expect the enrollment form. If atc
   rejects the proxy's `Host` header, preserve the public host in the proxy or add the exact
   replacement header value to `mcpHTTP.allowedHosts`.

To save the settings, merge an `mcpHTTP` section into `~/.config/atc/config.json` and restart
the HTTP server. Use `publicURL`, `host` and `port` for the origin and bind address. The
corresponding command-line flags override those values. Keep the loopback bind when the proxy
runs on the same host. For a bind beyond loopback, atc requires an HTTPS public URL, and you
still terminate TLS at the proxy.

If your proxy supplies `CF-Connecting-IP`, add its socket peer address as atc sees it to
`mcpHTTP.trustForwardedFrom`. Do this only for a proxy you trust to set the header. atc then
marks that forwarded address as trusted in security logs.

## Enrolling a passkey

1. On the HTTP server's host, run `atc passkeys enroll` as the server account to get a token.
2. Open `/enroll` on the public origin and enter the token. Create the passkey when prompted.
   Expect **Passkey enrolled.** If the token expires, run the command again.
3. Repeat on a second device if you want a backup passkey. Run `atc passkeys` to check that
   both appear.

For same-machine testing, start the server with `--public-url http://localhost:8414` and open
`http://localhost:8414/enroll`. Use `localhost` for the passkey ceremony.

## Adding a client

1. In ChatGPT, copy the redirect URI shown for your connection in the MCP server's management
   page. See the [ChatGPT redirect URL instructions](https://developers.openai.com/plugins/build/auth#redirect-url).
   In Claude, choose **Your own OAuth client** and use `https://claude.ai/api/mcp/auth_callback`.
   See [Claude's connector setup](https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp).
2. On the server host, register the connector. Repeat `--redirect-uri` if the same client
   uses more than one redirect URI.

   ```bash
   atc clients add "<connector_name>" --redirect-uri "<redirect_uri>"
   ```

   Enter the printed client ID and leave the secret blank. Set the server URL to
   `https://<public_host>/mcp`. If the callback differs, register a new client with the exact URI
   and use its ID in the connector and its target grant.

## Grant connector access to targets

1. On the daemon host, add the client ID to `principals` in `~/.config/atc/config.json`. Replace
   `<connector_id>` with the ID from `atc clients add` and `build-box` with a target you have
   configured. Use `service:<name>` for a service client.

   ```json
   {
     "principals": {
       "<connector_id>": { "targets": ["local", "build-box"] },
       "service:ci-bot": { "targets": ["local"] }
     }
   }
   ```

   Keep entries for clients that still need access. Without `principals`, a valid config grants
   the built-in local target through the local socket. With `principals`, unlisted clients get no targets.
2. Restart the daemon to apply the grants. If the connector misses a session or gets
   `target_forbidden` when spawning, check its targets and the daemon's default target. See
   [daemon connection and target grants](../architecture/access/request-authority.md#daemon-connection-and-target-grants)
   for which sessions a grant makes visible.

### Use a daemon on another host

1. Set up the [daemon's TCP listener and token file](./gateway.md#the-daemon-listener). On the HTTP
   server host, add a named entry to `daemons` in `~/.config/atc/config.json`.

   ```json
   {
     "daemons": {
       "build-host": {
         "address": "build.example.net:8415",
         "principal": "mcp-forwarder",
         "tokenFile": "~/.config/atc/build-host-token"
       }
     }
   }
   ```

   Put a listener token in the file. If you fetch it from a password manager, use
   `tokenCommand` in place of `tokenFile`. Set it to an array containing the command and its
   arguments that prints the token.
2. On the daemon host, add both `mcp-forwarder` and the connector or service ID to
   `principals`, then restart the daemon. Include each intended target in both entries.
3. Restart the HTTP server with `--daemon build-host`. If it cannot connect, check the listener
   address, token and connection principal. If the daemon refuses a connector ID, check that ID
   in the daemon config.

## Approving a connection

1. Start the connection from the assistant. On the sign-in page, check the client name and full
   return address. Close the page if you did not start the request.
2. Select **Sign in with a passkey** and verify yourself. Expect the consent page. If the sign-in
   expires or you run out of attempts, start the connection again in the assistant.
3. Tick the scopes you want to grant and approve the request. Grant `read` to list sessions.
   Grant `message` only if you want the connector to instruct agents that can run commands.
4. Ask the assistant to list atc sessions. Expect the sessions on targets the connector can reach.
   If you need more scopes, connect again and approve them with a fresh passkey sign-in.

## Recovering from a lost passkey

1. On the server host, run `atc passkeys` to find the lost passkey's ID. If you still have
   another passkey, run `atc passkeys remove <passkey_id>`. Sign in again with the one you kept.
2. If you have no usable passkey, reset enrollment from the server account's shell. This removes
   every passkey and unused enrollment token and ends browser sign-ins. Existing grants stay active.

   ```bash
   atc passkeys enroll --reset
   ```

   Use the new token on `/enroll` and check that you can sign in.
3. If someone else could have used the lost passkey, run `atc grants` to identify grants to
   revoke. Run `atc grants --revoke=<grant_id>` for each one. The client loses that grant on its
   next request, and a live terminal watch ends at its next access check.

## Connect a service client

1. Run `atc mcp service-secret` to generate a secret and digest. Store the secret for the client
   when atc prints it. Put the digest in a file owned by the server account with mode `600`.

   ```json
   {
     "resource": "https://<public_host>/mcp",
     "clients": {
       "ci-bot": { "scopes": ["read"], "secretDigests": ["<digest>"] }
     }
   }
   ```

2. Start the HTTP server with `--service-token-file ~/.config/atc/service-tokens.json` and grant
   `service:ci-bot` its targets in the daemon config. If startup fails, check the file permissions
   and make sure `resource` matches the public MCP URL.
3. Have the service POST the form field `grant_type=client_credentials` to
   `https://<public_host>/oauth2/token`. Use `Authorization: Basic` with the client ID
   `service:ci-bot` and its secret. If building the header yourself, form-encode each value,
   join them with a colon, then base64-encode the result. Send the returned access token as a
   bearer token to `/mcp`.

To rotate a secret, add the new digest beside the old one and send the HTTP server `SIGHUP`.
Switch the client to the new secret and check that it can get a token. Remove the old digest and
send `SIGHUP` again. If atc rejects the new file, it logs the reason and keeps using the previous
file's settings. See [service token file fields](./gateway.md#service-tokens).

## Watch a terminal in a browser

1. On your own machine, create a token file for a loopback-only server. Use a fresh path.

   ```bash
   mkdir -p ~/.config/atc
   (umask 077; set -C; openssl rand -hex 32 > ~/.config/atc/viewer-token)
   ```

2. Start a loopback server with the token file. If `8414` is in use, substitute a free port
   throughout the example.

   ```bash
   atc mcp --http --host 127.0.0.1 --port 8414 --public-url http://localhost:8414 \
     --token-file ~/.config/atc/viewer-token --allowed-origin http://127.0.0.1:8000
   ```

3. Save [live-terminal.html](./live-terminal.html) in a folder of its own and serve it. Open
   the viewer URL with the session ID and token.

   ```bash
   python3 -m http.server 8000 --bind 127.0.0.1 --directory <page_folder>
   ```

   ```text
   http://127.0.0.1:8000/live-terminal.html#server=http://127.0.0.1:8414&session=<session_id>&token=<token>
   ```

   Use `atc_sessions_list` or the session's `ATC_SESSION_ID` to find the ID. Expect a
   read-only view of the session's screen. If the socket fails to open, check the page's exact
   origin against `--allowed-origin` and check that the token and session ID match the server.

For a viewer using the public proxy, use HTTPS for the page and server, allow the WebSocket
upgrade at the proxy, and give the viewer an OAuth access token with `read` and access to the
session. List the page's origin in `mcpHTTP.allowedOrigins` or add it with `--allowed-origin`.
Keep the owner-token server off the proxy. See
[terminal snapshots for watchers](../architecture/sessions/terminal-attachment.md#snapshots-for-watchers).

## Running under systemd

1. Put the daemon unit at `~/.config/systemd/user/atc-daemon.service`. Use the path to your
   installed atc binary. If you run the daemon as a unit, reuse it and use its name in
   the MCP unit. Stop any daemon you started by hand so the unit can take the state lock.

   ```ini
   [Service]
   ExecStart=%h/.local/bin/atc daemon
   Restart=always

   [Install]
   WantedBy=default.target
   ```

2. Put the HTTP server unit at `~/.config/systemd/user/atc-mcp-http.service`. Replace
   `<public_host>` with the proxy hostname and add any flags you used to set up the server.

   ```ini
   [Unit]
   After=atc-daemon.service
   Requires=atc-daemon.service

   [Service]
   ExecStart=%h/.local/bin/atc mcp --http --wait-for-daemon --public-url https://<public_host>
   Restart=always
   RestartSec=5

   [Install]
   WantedBy=default.target
   ```

   `After=` orders startup. Use `--wait-for-daemon` to wait for the socket and let systemd retry
   if the wait times out. Without the flag, MCP can start a daemon that takes the unit's state lock.
   Keep `Restart=always` so systemd restarts the daemon after a clean exit outside systemd.
   With `Requires=`, explicitly stopping or restarting the daemon does the same to MCP.
3. Stop the foreground MCP server to free the port. Start the units and check the MCP journal
   for the serving line.

   ```bash
   systemctl --user daemon-reload
   systemctl --user enable --now atc-daemon.service atc-mcp-http.service
   journalctl --user -u atc-mcp-http.service -n 30
   ```

   Check the daemon journal if MCP keeps waiting. After a restart, retry any pending approval.
