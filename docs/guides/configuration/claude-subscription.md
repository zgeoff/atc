# Claude subscription on imps

Use your Claude subscription to sign in to Claude Code sessions on an
[imp target](./targets.md#imp-targets). Choose a stock Claude entry, which has no `baseURL`, and add
`auth` to it. Store the token in impd. You can use the same entry to give sessions an HTTP MCP
server or an API key for a script. See
[Runtime credentials](../../architecture/access/runtime-credentials.md) for how atc grants access
and checks it on later launches.

## Set up subscription sign-in

1. Run `claude setup-token` on your machine and complete Claude Code's sign-in to get a subscription
   token. See the
   [Claude Code authentication guide](https://code.claude.com/docs/en/authentication).
2. Store the token in impd as a `custom` secret named `claude-setup-token`. Use `api.anthropic.com`
   as the host and a bearer `authorization` header. Follow the
   [impz secret setup steps](https://github.com/zgeoff/impz/blob/main/docs/guides/connectors.md#secrets-and-grants).
3. Include `claude-setup-token` in the target's impd token's `--grantable` list so the daemon can
   grant the imp access to the secret. See
   [Granting secrets](https://github.com/zgeoff/impz/blob/main/docs/guides/tokens.md#granting-secrets).
4. In the daemon's [atc config](../configuration.md), add the profile for the secret and select it
   in the Claude entry. Keep any other profiles the entry uses.

   ```json
   {
     "authProfiles": {
       "claude": {
         "secret": "claude-setup-token",
         "host": "api.anthropic.com",
         "header": "authorization",
         "scheme": "bearer"
       }
     },
     "agents": { "claude": { "auth": { "profiles": ["claude"] } } }
   }
   ```

5. [Reload the daemon config](./agents.md#reloading-without-a-restart) and start a new Claude
   session on the imp target. Send a prompt to verify subscription sign-in. Claude still uses your
   local sign-in on the local target.

If the Claude entry disappears from the picker, check the daemon's config messages. If atc reports
that a setting overrides sign-in, remove it from the reported location. The setting can be in the
agent entry, the target environment, or the workspace's Claude settings. If atc reports that it
cannot read or parse a project settings file, fix the file and retry the launch.

## Renew the subscription token

1. If Claude rejects the sign-in, check the imp's grant for `claude-setup-token`. If the grant is
   missing or atc reports `auth_grant_missing`, use the
   [session rebind procedure](../../architecture/access/runtime-credentials.md#rebinding-a-guest).
2. If the token has expired, run `claude setup-token` again. Replace the value of
   `claude-setup-token` with the new token. Keep the same secret name and rules to preserve its
   grants. Follow
   [Rotate or rebind](https://github.com/zgeoff/impz/blob/main/docs/guides/connectors.md#rotate-or-rebind).
3. Send another prompt in Claude to verify the renewed token.

## Carry your Claude settings into the imp

1. On the daemon's machine, put the files and settings you want to use in the Claude config folder.
   Use `$CLAUDE_CONFIG_DIR` if set in the daemon's environment. Otherwise, use `~/.claude`. When
   Claude starts, atc copies these items into the session's Claude config.

   - `CLAUDE.md`, `statusline.sh`, files under `agents/` and `output-styles/`, and folders under
     `skills/` that contain a `SKILL.md`. atc skips names that start with a dot and can follow
     symlinks outside the config folder. If a file is missing or you want to keep it on the host,
     check where the symlink points.
   - Selected values from `settings.json`, including model and effort, output style, attribution,
     editor and TUI settings, permissions, and the status line. For `env`, atc copies only
     `CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS`. atc sets the copied default permission mode to `auto`
     and drops `permissions.blockReadsOutsideWorkingDirectories` from the copy.

   Your host sign-in files, history, and plugins stay on the host. For tools that need a credential,
   use [Add tools](#add-tools).

2. Start or revive a session to apply changes, including file removals. If a setting differs from
   the one on the host, check the workspace settings and then the atc agent entry. A value in the
   workspace can override the copied value, and a value in the agent entry can override both. See
   [Agent integration](../../architecture/sessions/agent-integration.md#instrumentation) for how atc
   passes settings to Claude Code.

## Add tools

Add the server or the API key to the same stock Claude entry you use for subscription sign-in. Store
the credentials in impd. Claude's tools get placeholders.

### Add an HTTP MCP server

1. Store the server's token in impd as a `custom` secret named `records-mcp`. Use `mcp.example.com`
   as the host and a bearer `authorization` header. Include the secret in the target token's
   `--grantable` list so the daemon can grant its use.
2. Add the profile and server below to your atc config. Keep `claude` and any existing profiles in
   `auth.profiles`. Use an HTTPS URL with the same host as the profile. impd applies that profile's
   credential to requests to the server's host.

   ```json
   {
     "authProfiles": {
       "records-mcp": {
         "secret": "records-mcp",
         "host": "mcp.example.com",
         "header": "authorization",
         "scheme": "bearer"
       }
     },
     "agents": {
       "claude": {
         "auth": {
           "profiles": ["claude", "records-mcp"],
           "mcpServers": {
             "records": { "url": "https://mcp.example.com/mcp", "profile": "records-mcp" }
           }
         }
       }
     }
   }
   ```

3. Reload the daemon config, start a new session on the imp, and open `/mcp`. Look for `records` and
   try one of its tools. If the server is missing, check the daemon's config messages. If Claude
   reports an authentication failure, check the imp's grant and the server token in impd.

### Give a script an API key

1. Store the API key in impd as a `custom` secret named `reports-api`. Use `api.example.com` as the
   host and a bearer `authorization` header. Include the secret in the target token's `--grantable`
   list so the daemon can grant its use.
2. Add the profile and variable below to your atc config. If you also set up the MCP server, append
   `reports-api` to the existing `auth.profiles` list. Choose a variable name that you have not used
   in the agent entry or any selected profile. atc sets `REPORTS_API_KEY` to `broker-placeholder`.

   ```json
   {
     "authProfiles": {
       "reports-api": {
         "secret": "reports-api",
         "host": "api.example.com",
         "header": "authorization",
         "scheme": "bearer"
       }
     },
     "agents": {
       "claude": {
         "auth": {
           "profiles": ["claude", "reports-api"],
           "placeholderEnv": { "REPORTS_API_KEY": { "profile": "reports-api" } }
         }
       }
     }
   }
   ```

3. Reload the daemon config and start a new session on the imp. Run your script and use
   `REPORTS_API_KEY` as the bearer token for a request to `https://api.example.com`. If the Claude
   entry disappears, check the daemon's config messages for a rejected binding. If the service
   rejects the request, check the host, the imp's grant, and the key in impd.
