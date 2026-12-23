# Remote MCP

Connect a hosted assistant such as ChatGPT or Claude to your atc sessions with `atc mcp --http`. Put
the HTTP server behind an HTTPS proxy or tunnel. Enroll a passkey, then choose the connector's OAuth
scopes and approve the connection in your browser. Set the connector's allowed targets in the daemon
config. See
[how atc checks and forwards HTTP requests](../architecture/access/request-authority.md#http-grants-and-forwarding).

## Start the MCP server

For a Claude connector, make the HTTPS endpoint reachable from Anthropic's servers on port `443`.
See
[Claude's network requirements](https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp).

1. Route your HTTPS hostname through a TLS-terminating proxy or tunnel to `http://127.0.0.1:8414`.
   Forward the whole origin for OAuth discovery and sign-in. For a client on your tailnet, you can
   use `tailscale serve`.
2. On the atc host, start the server and pass the public origin as `--public-url`.

   ```bash
   atc mcp --http --public-url https://<public_host>
   ```

   Find the public MCP URL and local listener address in the `atc mcp --http: serving` log line.

3. Open `https://<public_host>/enroll` in your browser. Expect the enrollment form. If atc rejects
   the proxy's `Host` header, preserve the public host in the proxy or add the exact replacement
   header value to `mcpHTTP.allowedHosts`.

To save the settings, merge an `mcpHTTP` section into `~/.config/atc/config.json` and restart the
HTTP server. Set `publicURL` for the origin and `host` and `port` for the listener address. The
corresponding flags override these values. Keep the listener on loopback if the proxy runs on the
same host. Beyond loopback, atc requires an HTTPS public URL. Terminate TLS at the proxy.

If your proxy sets `CF-Connecting-IP` and you trust it to do so, add the address that atc sees for
the proxy connection to `mcpHTTP.trustForwardedFrom`. atc then marks the forwarded address as
trusted in security logs.

## Enrolling a passkey

1. On the HTTP server's host, run `atc auth passkey enroll` as the server account to get a token.
2. Open `/enroll` on the public origin and enter the token. Create the passkey when prompted. Expect
   **Passkey enrolled.** If the token expires, run the command again.
3. Repeat on a second device if you want a backup passkey. Run `atc auth passkey list` to check that
   both appear.

For same-machine testing, start the server with `--public-url http://localhost:8414` and open
`http://localhost:8414/enroll`. Use `localhost` when you enroll the passkey.

## Adding a client

1. In ChatGPT, copy the redirect URI shown for your connection in the MCP server's management page.
   See the
   [ChatGPT redirect URL instructions](https://developers.openai.com/plugins/build/auth#redirect-url).
   In Claude, choose **Your own OAuth client** and use `https://claude.ai/api/mcp/auth_callback`.
   See
   [Claude's connector setup](https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp).
2. On the server host, register the connector. Repeat `--redirect-uri` if the same client uses more
   than one redirect URI.

   ```bash
   atc auth client add "<connector_name>" --redirect-uri "<redirect_uri>"
   ```

   Enter the printed client ID and leave the secret blank. Set the server URL to
   `https://<public_host>/mcp`. If the connector uses a different callback URI, register a new
   client with that exact URI. Use the new client ID in the connector and its target grant.

## Grant connector access to targets

1. On the daemon host, add the client ID to `principals` in `~/.config/atc/config.json`. Replace
   `<connector_id>` with the ID from `atc auth client add` and `build-box` with a target you have
   configured. Use `service:<name>` for a service client.

   ```json
   {
     "principals": {
       "<connector_id>": { "targets": ["local", "build-box"] },
       "service:ci-bot": { "targets": ["local"] }
     }
   }
   ```

   Keep entries for clients that still need access. If you omit `principals` from a valid config,
   named principals can use the built-in local target over the Unix socket. If you set `principals`,
   only listed Unix socket principals can access targets. Add an entry for every TCP principal.

   Grant targets only to clients you trust. A client that may start sessions can use any skill that
   atc can read on the daemon host.

2. Restart the daemon to apply the grants. If you can't see a session through the connector or get
   `target_forbidden` when spawning one, check its
   [target grants](../architecture/access/request-authority.md#daemon-connection-and-target-grants)
   and the daemon's default target.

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

   Put a listener token in the file. To fetch the token from a password manager, replace `tokenFile`
   with `tokenCommand`. Set `tokenCommand` to an array with the command that prints the token and
   any arguments it takes.

2. On the daemon host, add both `mcp-forwarder` and the connector or service ID to `principals`,
   then restart the daemon. Include each intended target in both entries.
3. Restart the HTTP server with `--daemon build-host`. If it cannot connect, check the listener
   address, token and connection principal. If the daemon refuses a connector ID, check that ID in
   the daemon config.

## Approving a connection

1. Start the connection from the assistant. On the sign-in page, check the client name and full
   return address. Close the page if you did not start the request.
2. Select **Sign in with a passkey** and verify yourself. Expect the consent page. If the sign-in
   expires or you run out of attempts, start the connection again in the assistant.
3. Tick the scopes you want to grant and approve the request. Grant `read` to list sessions. Grant
   `message` only if you want the connector to instruct agents that can run commands.
4. Ask the assistant to list sessions. To see a session, you need grants for every target in its
   tree. Check the targets of the top-level session and all its sub-sessions. If you need more
   scopes, connect again and approve them with a fresh passkey sign-in.

## Recovering from a lost passkey

1. On the server host, run `atc auth passkey list` to find the lost passkey's ID. If you still have
   another passkey, run `atc auth passkey remove <passkey_id>`. Sign in again with the one you kept.
2. If you have no usable passkey, reset enrollment from the server account's shell. This removes
   every passkey and unused enrollment token and ends browser sign-ins. Existing grants stay active.

   ```bash
   atc auth passkey enroll --reset
   ```

   Use the new token on `/enroll` and check that you can sign in.

3. If someone else could have used the lost passkey, run `atc auth grant list` to identify grants to
   revoke. Run `atc auth grant remove <grant_id>` for each one. The client loses that grant on its
   next request. Anyone watching a terminal under that grant loses access at the next access check.
   If a grant ID starts with two dashes, run `atc auth grant remove -- <grant_id>`.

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
3. [Exchange the secret for an access token](./gateway.md#service-tokens) on your MCP server's
   public origin. Use `service:ci-bot` as the client ID and send the bearer token to `/mcp`.

To rotate a secret, add the new digest beside the old one and send the HTTP server `SIGHUP`. Switch
the client to the new secret and check that it can get a token. Remove the old digest and send
`SIGHUP` again. If atc rejects the new file, it logs the reason and keeps using the previous file's
settings. See [service token file fields](./gateway.md#service-tokens).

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

3. Save [live-terminal.html](./live-terminal.html) in a folder of its own and serve it. Open the
   viewer URL with the session ID and token.

   ```bash
   python3 -m http.server 8000 --bind 127.0.0.1 --directory <page_folder>
   ```

   ```text
   http://127.0.0.1:8000/live-terminal.html#server=http://127.0.0.1:8414&session=<session_id>&token=<token>
   ```

   Use `atc_sessions_list` or the session's `ATC_SESSION_ID` to find the ID. Expect a read-only view
   of the session's screen. If the socket fails to open, check the page's exact origin against
   `--allowed-origin` and check that the token and session ID match the server.

For a viewer behind the public proxy, use HTTPS for the page and server. Allow WebSocket upgrades at
the proxy. Give the viewer an OAuth access token with `read` and access to the session. List the
page's origin in `mcpHTTP.allowedOrigins` or add it with `--allowed-origin`. Keep the server that
uses the owner token off the proxy. See
[terminal snapshots for watchers](../architecture/sessions/terminal-attachment.md#snapshots-for-watchers).

## Running under systemd

1. Put the daemon unit at `~/.config/systemd/user/atc-daemon.service`. Use the path to your
   installed atc binary. If you run the daemon as a unit, keep it and use its name in the MCP unit.
   Stop any daemon you started by hand so systemd can start one that takes the state lock.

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

   Use `After=` to start MCP after the daemon unit. Use `--wait-for-daemon` so MCP waits for the
   socket and systemd retries on timeout. Without the flag, MCP can start a daemon that takes the
   unit's state lock. Keep `Restart=always` so systemd restarts the daemon after a clean exit
   outside systemd. Keep `Requires=` so systemd stops or restarts MCP when you do the same to the
   daemon unit.

3. Stop the foreground MCP server to free the port. Start the units and check the MCP journal for
   `atc mcp --http: serving`.

   ```bash
   systemctl --user daemon-reload
   systemctl --user enable --now atc-daemon.service atc-mcp-http.service
   journalctl --user -u atc-mcp-http.service -n 30
   ```

   Check the daemon journal if MCP keeps waiting. After a restart, retry any pending approval.
