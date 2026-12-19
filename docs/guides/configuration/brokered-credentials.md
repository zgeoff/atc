# Brokered credentials

To give a session on an imp access to GitHub or another service, set up a tool, or export logs, use
an auth profile for a credential you keep in impd. Add the secret to impd, include it in the target
token's `--grantable` list, and select the profile on your agent entry. See
[Runtime credentials](../../architecture/access/runtime-credentials.md) for how atc checks and
updates grants.

## Connect a secret to an agent

1. Add the secret to the impd that serves your target. Include the secret name in `--grantable` when
   you create the target's impd management token so atc can grant access at session startup. See the
   [impz guide to secrets and grants](https://github.com/zgeoff/impz/blob/main/docs/guides/connectors.md#secrets-and-grants).
2. In `~/.config/atc/config.json`, add a named entry under `authProfiles` and set `secret` to the
   name you registered in impd. For a `custom` or `oauth` profile, match `host`, `header` and
   `scheme` to the secret's rule in impd. Use the exact lowercase hostname without a port and the
   lowercase header name. Use `bearer` for a bearer token or `raw` for the value alone. atc uses
   `custom` when you leave out `kind`.
3. Add the profile name to the agent entry's `auth.profiles`. If you need another profile every time
   you use this one, add the other profile's name to the first profile's `dependencies` so atc
   selects both for the agent. Apply the settings for your service below before you restart the
   daemon. If your agent needs extra settings, follow the sign-in instructions in
   [Brokered gateways](./brokered-gateways.md),
   [Claude subscription on imps](./claude-subscription.md), or
   [Codex subscription on imps](./codex-subscription.md).
4. [Reload the daemon](./agents.md#reloading-without-a-restart), and start a new session with that
   agent on the imp target. Try a request to the service from the session to check that the grant
   works. If the target disappears after you add a profile, check the daemon log for invalid secret
   or header names across all profiles, even ones your agent never selects. If launch fails after
   you select the target, check that its token can grant the named secrets and that your profiles
   match the rules in impd.

## Select a model credential for pi

1. In the pi entry, name the model provider's profile directly in `auth.profiles`. Use only
   `profiles` under `auth`. Find the profile's host, header and scheme in the table to see which
   model credential variable atc sets.

   | Host                | Header          | Scheme   | Variable                |
   | ------------------- | --------------- | -------- | ----------------------- |
   | `api.anthropic.com` | `authorization` | `bearer` | `ANTHROPIC_OAUTH_TOKEN` |
   | `api.anthropic.com` | `x-api-key`     | `raw`    | `ANTHROPIC_API_KEY`     |
   | `api.openai.com`    | `authorization` | `bearer` | `OPENAI_API_KEY`        |

   atc uses `broker-placeholder` for API keys and `sk-ant-oat01-broker-placeholder` for Anthropic
   OAuth. atc sets a model credential variable only when the profile matches a row in the table.

2. Start a headless pi session on the imp with a model from the provider you configured. Submit a
   prompt and check that you get a reply. If pi reports a missing key on the imp, check that you
   selected the matching provider profile directly. For a local launch of the same entry, set
   `apiKeyHelper` on the entry to supply the key.

## Give a session GitHub access

1. For an existing GitHub token, register a `github` secret in impd and set the profile's `kind` to
   `github`. For a GitHub App, register one `github-app` secret per role with that role's
   permissions and set each profile's `kind` to `github-app`. Include every secret you plan to use
   in the target token's grantable list.
2. For a GitHub App role that needs only the workspace repo, keep the default `repos` value of
   `session`. Set `repos` to `all` for a role that needs every repo of the workspace repo's owner
   that the App's installation covers. atc grants by the owner and name of the workspace's GitHub
   repo, and impd finds the App's installation on that owner, so one secret serves every account the
   App is installed on. atc skips the grant for a workspace without a GitHub repo.
3. Add one GitHub profile beside the model profile in `auth.profiles`. Start the session and check
   access with `gh` or Git over HTTPS. If GitHub returns `403` or `404` for a GitHub App role, check
   that the App is installed on the workspace repo's owner, then the role permissions and the
   workspace remote. If the launch reports a missing `grantScopes` feature, upgrade impd before
   using the GitHub App role.

## Profile variables

1. To set up a tool on an imp, register its secret in impd with the host, header and scheme the tool
   uses. For 1Password Connect, add this profile to your config with your own secret name and
   hostname.

   ```json
   {
     "authProfiles": {
       "connect": {
         "secret": "connect",
         "host": "connect.example.com",
         "header": "authorization",
         "scheme": "bearer",
         "env": {
           "OP_CONNECT_HOST": "https://connect.example.com",
           "OP_CONNECT_TOKEN": "broker-placeholder"
         }
       }
     }
   }
   ```

2. Use either `broker-placeholder` or the profile's exact HTTPS origin for each profile variable.
   Select the profile and start the agent on the imp. Run the tool in the session with the endpoint
   and placeholder token you set. impd supplies the real token on requests to that host. If atc
   rejects the agent entry because of a variable conflict, define the variable in one place.

## Profile telemetry

1. Register the log collector's credential in impd and add a profile for the collector's host. Set
   `"telemetry": { "logs": true }` on that profile and select it alongside the agent's sign-in
   profiles. Enable log export on only one selected profile.
2. Start the agent on the imp. Check that the collector received logs at `/v1/logs`. atc sets
   exporter variables for Claude Code and writes exporter config for brokered Codex. If atc reports
   an [exporter conflict](../../../packages/config/src/auth/resolve-auth-profiles.ts), remove the
   duplicate setting named in the error message from your config.
