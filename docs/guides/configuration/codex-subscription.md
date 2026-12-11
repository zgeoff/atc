# Codex subscription on imps

Use your ChatGPT sign-in to run Codex on an [imp target](./targets.md#imp-targets). Give the refresh
token to impd and select its credential profile in atc. Expect your local copy to stop working when
ChatGPT rotates the token on impd's first refresh. See
[Runtime credentials](../../architecture/access/runtime-credentials.md) for how atc grants access to
the secret.

## Start a Codex session

1. Sign in to Codex with ChatGPT on your machine. Use
   `codex -c 'cli_auth_credentials_store="file"' login` to save the sign-in in `~/.codex/auth.json`
   (or `auth.json` under your `CODEX_HOME`).
2. Add the refresh token from the file to impd as the `oauth` secret `codex-chatgpt`. Use the
   `impz secret add` command in the
   [impz Codex example](https://github.com/zgeoff/impz/blob/main/docs/guides/connectors.md#oauth-secrets)
   with the secret name `codex-chatgpt` and the client ID `app_EMoamEEZ73f0CkXaXp7hrann`. Wait for
   the secret to show `ready`. If you use Codex locally, sign in again after the secret shows
   `ready`.
3. Include `codex-chatgpt` in the `--grantable` list for the target's impd token so atc can grant an
   imp access to the secret.
4. Merge the profile and its selection into your atc config. Keep the other profiles you use in your
   Codex entry.

   ```json
   {
     "authProfiles": {
       "codex": {
         "secret": "codex-chatgpt",
         "kind": "oauth",
         "host": "chatgpt.com",
         "header": "authorization",
         "scheme": "bearer"
       }
     },
     "agents": {
       "codex": { "auth": { "profiles": ["codex"] } }
     }
   }
   ```

5. [Restart the daemon](../using-atc.md#restarting-the-daemon) and
   [start a Codex session](../using-atc.md#spawning-a-session) on the imp target. Send a prompt to
   check that Codex can answer with your ChatGPT sign-in. If the Codex entry disappears after
   restart, check the daemon's startup output for the config error.

Enable [clone trust](./targets.md#clone-trust) only for repositories whose Codex hooks you trust to
run without approval. Set folder trust in the target or launch settings to use it across launches.
If you approve folder trust in the Codex TUI, atc discards that approval on the next launch.

## Renew the sign-in

If atc reports `auth_signin_needed`, check the secret in impd. If the secret shows `pending`, check
the first refresh error and wait for `ready` before you retry the session. Renew the sign-in if impd
requires a new login or if the sign-in lacks a ChatGPT account ID.

1. Sign in to Codex with ChatGPT again to get a fresh refresh token.
2. Use `--replace` to update the same impd secret with the new token. Follow the
   [impz renewal steps](https://github.com/zgeoff/impz/blob/main/docs/guides/connectors.md#refresh-schedule-and-states)
   and check for `ready`.
3. Retry the session. If you use Codex locally, sign in again there after impd refreshes the
   replacement token.

## Use the same sign-in for Codex tools in Claude

1. Add `codex` to your Claude entry's `auth.profiles` beside its existing profiles. Leave
   `OPENAI_API_KEY`, `CODEX_API_KEY`, and `CODEX_ACCESS_TOKEN` out of the entry's `env` and
   `settings.env` so they cannot override the sign-in.
2. Restart the daemon and start a new Claude session on the imp target. Ask Claude to run Codex.
   Codex uses the home directory that atc prepares for the brokered sign-in. Codex starts without
   the image's Codex settings, including the model and MCP servers.
3. If Codex uses the image's sign-in or settings, check the secret in impd. Claude can still start
   with the image's Codex setup if atc cannot sign Codex in with the secret. Renew the secret if
   needed and start a new Claude session to check the sign-in again.
