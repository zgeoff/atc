# Run a Claude gateway with brokered credentials

To run Claude Code from an imp against a Claude-compatible backend, set up a brokered gateway.
Match Claude's credential variable to the header your backend expects and store the key in impd.
To run the same agent on the daemon's machine, give it a local key helper.

1. Check which header your backend expects. For that header, set the variable below in
   `auth.placeholderEnv` to `broker-placeholder`. Set the profile's header and scheme to the
   values in the same bullet.

   - For `Authorization: Bearer <key>`, use `ANTHROPIC_AUTH_TOKEN`, header `authorization` and
     scheme `bearer`.
   - For `x-api-key: <key>`, use `ANTHROPIC_API_KEY`, header `x-api-key` and scheme `raw`.

2. Store the key in impd as a custom secret for the backend's hostname, header and scheme.
   Include the secret in the imp target token's `--grantable` list so atc can grant it to the
   session's imp. Follow the impz [credential connectors guide](https://github.com/zgeoff/impz/blob/main/docs/guides/connectors.md#secrets-and-grants)
   and the [atc guide to imp targets](./targets.md#imp-targets).

3. Merge the profile and agent into `~/.config/atc/config.json` on the daemon's machine. Replace
   the example hostname, URL and secret name with yours. Use the same hostname in `host` and
   `baseURL`. For a bearer token on the imp and a key helper on the local target, use this example.

   ```json
   {
     "authProfiles": {
       "backend": {
         "secret": "backend-key",
         "host": "api.example.com",
         "header": "authorization",
         "scheme": "bearer"
       }
     },
     "agents": {
       "backend": {
         "kind": "claude",
         "baseURL": "https://api.example.com/anthropic",
         "apiKeyHelper": "/home/dev/.local/bin/backend-key",
         "auth": {
           "profiles": ["backend"],
           "placeholderEnv": { "ANTHROPIC_AUTH_TOKEN": "broker-placeholder" }
         }
       }
     }
   }
   ```

   For an API key header, replace the example's `header` and `scheme` with `x-api-key` and `raw`.
   Replace the placeholder entry with `"ANTHROPIC_API_KEY": "broker-placeholder"`.

   To run the agent locally, point `apiKeyHelper` at a command that prints the backend key. If you
   only run the agent with brokered credentials, omit `apiKeyHelper`. If an interactive session
   needs different Claude arguments on the imp, put the full list in `auth.args`. For example,
   use the imp's path for `--plugin-dir`. Keep the local list in `args`.

4. [Reload the daemon's config](./agents.md#reloading-without-a-restart). Start a session with the
   agent on the imp and send a prompt. Expect a reply from the backend. If you set a local key
   helper, repeat the test with the same agent on the local target.

## If the gateway fails to start or answer

- If you can't find the agent, check the daemon log for config errors. If atc refuses the
  placeholder, check that you set exactly one of Claude's two credential variables. Check that
  the profile for `baseURL` uses the matching header and scheme.
- If atc reports a grant refusal or mismatch, check the target token's grantable list and
  compare the secret's host, header and scheme in impd with the profile in atc.
- If a session using `x-api-key` exits because `ANTHROPIC_AUTH_TOKEN` is set, remove that variable
  from the imp's launch environment and try again. If you switch an existing session to
  `x-api-key`, approve the placeholder in that session when Claude asks.
- If atc flags an environment override, remove the named variable from the gateway's `env`,
  `settings.env` or `auth.placeholderEnv`. Leave the proxy and CA variables to impd. Regardless
  of case, omit `HTTPS_PROXY`, `HTTP_PROXY`, `ALL_PROXY`, `NO_PROXY`,
  `NODE_USE_ENV_PROXY`, `SSL_CERT_FILE`, `SSL_CERT_DIR`, `NODE_EXTRA_CA_CERTS`, `GIT_SSL_CAINFO`,
  `REQUESTS_CA_BUNDLE` and `CURL_CA_BUNDLE` from those settings.

See [Runtime credentials](../../architecture/access/runtime-credentials.md) for how atc binds
credentials to an imp.
