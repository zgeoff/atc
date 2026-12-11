# Brokered credentials

Use an auth profile to give a session on an imp access to a service whose credential you keep in
impd. Add the secret to impd, include it in the target token's `--grantable` list, and select the
profile on your agent entry. Use the same steps to give the session GitHub access, set up a tool, or
export logs. See how atc checks and updates grants in
[Runtime credentials](../../architecture/access/runtime-credentials.md).

## Connect a secret to an agent

1. Add the secret to the impd that serves your target. Include the secret name in `--grantable` when
   you create the target's impd management token so atc can grant access at session startup. See the
   [impz guide to secrets and grants](https://github.com/zgeoff/impz/blob/main/docs/guides/connectors.md#secrets-and-grants).
2. In `~/.config/atc/config.json`, add a named entry under `authProfiles` and set `secret` to the
   name you registered in impd. For a `custom` or `oauth` profile, match `host`, `header` and
   `scheme` to the secret's rule in impd. Use the exact lowercase hostname without a port and the
   lowercase header name. Use `bearer` for a bearer token or `raw` for the value alone. atc uses
   `custom` when you leave out `kind`.
3. Add the profile name to the agent entry's `auth.profiles`. If every use of that profile also
   needs another profile, put the other profile's name in `dependencies` on the first one. atc
   selects both for that agent. Apply the settings for your service below before you restart the
   daemon. If the agent needs extra settings, follow its sign-in guide. See
   [Brokered gateways](./brokered-gateways.md),
   [Claude subscription on imps](./claude-subscription.md), or
   [Codex subscription on imps](./codex-subscription.md).
4. Restart the daemon and start a new session with that agent on the imp target. Try a request to
   the service from the session to check that the grant works. If the target disappears after you
   add a profile, check the daemon log for invalid secret or header names, including in profiles
   your agent never selects. If launch fails after you select the target, check that its token can
   grant the named secrets and that your profiles match the rules in impd.

## Select a model credential for pi

1. In the pi entry, name the model provider's profile directly in `auth.profiles`. Use only
   `profiles` under `auth`. atc sets the model credential variable based on the selected profile's
   host, header and scheme.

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
2. For a GitHub App role that needs only the workspace repo, leave `repos` at its default,
   `session`. Choose an installation that covers the workspace's GitHub owner and repo. atc grants
   by repo name within that installation and skips the grant for a workspace without a GitHub repo.
   Set `repos` to `all` for a role that needs every repo covered by the installation.
3. Add one GitHub profile beside the model profile in `auth.profiles`. Start the session and check
   access with `gh` or Git over HTTPS. If GitHub returns `403` or `404` for a GitHub App role, check
   the installation, role permissions and workspace remote. If the launch reports a missing
   `grantScopes` feature, upgrade impd before using the GitHub App role.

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
   Select the profile and start the agent on the imp. Run the tool in the session. The tool uses the
   endpoint and placeholder token you set. impd supplies the real token on requests to that host. If
   atc rejects the agent entry over a variable conflict, define the variable in one place.

## Profile telemetry

1. Register the log collector's credential in impd and add a profile for the collector's host. Set
   `"telemetry": { "logs": true }` on that profile and select it alongside the agent's sign-in
   profiles. Enable log export on only one selected profile. atc sets the exporter variables.
2. Start the agent on the imp and check the collector for logs. Claude Code sends logs to
   `https://<collector_host>/v1/logs`. Codex uses the same path when atc writes its exporter config.
   See the [Codex subscription guide](./codex-subscription.md) for when atc writes that config. If
   atc rejects the agent entry, remove any exporter settings that duplicate the profile's settings.
