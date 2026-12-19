# Configure agents and gateways

Edit `~/.config/atc/config.json` on the machine running the daemon to add agents or configure
several profiles for one agent. Use a separate entry for a Claude-compatible backend or for a
profile with different defaults. Reload the daemon and start a session with the entry you changed.

## Add an agent profile

1. Open the config and find `agents`. If you still use the old agent keys, follow
   [Migrating from the old keys](#migrating-from-the-old-keys) first.
2. Add the profiles you want to use under `agents`. Keep the existing entries you still use. You can
   omit `kind` if it matches the entry ID, as in `"codex": {}`. Give a second profile its own ID and
   set its `kind` explicitly.

   ```json
   {
     "agents": {
       "claude": {},
       "claude-review": {
         "kind": "claude",
         "label": "Claude Review",
         "mark": "r",
         "model": "sonnet",
         "permissionMode": "plan"
       },
       "codex": {},
       "grok": {}
     }
   }
   ```

   If the daemon can't find the Claude, Codex, or Grok executable, set `bin` to its absolute path on
   the machine where the agent runs. For Grok or Codex terminal reports, follow the
   [hook setup](../using-atc.md#grok-and-codex-hooks).

3. [Reload](#reloading-without-a-restart) and start a session. Pick **Claude Review** in the
   [terminal UI](../using-atc.md#spawning-a-session), or pass `"agent": "claude-review"` in a spawn
   request. For a single launch, override defaults with the options that the spawn request supports.
   See [launch plans](../../architecture/sessions/agent-integration.md#launch-plans).

Use `env` for variables specific to an entry. See
[session variables](./targets.md#session-variables) for variables you set on an imp target. To load
a skill, add its folder to `skills`. Use absolute paths or paths starting with `~/` on the daemon's
machine. Include a `SKILL.md` in each folder.

### Set the permission mode

Set the default with `permissionMode` on the entry. To override the default for one session, set
`permissionMode` on `session.spawn`. For Claude, both take precedence over `--permission-mode` in
`args`, which takes precedence over `permissions.defaultMode` in `settings`. If you want the same
mode in terminal and headless sessions, set it explicitly. Local Claude headless turns default to
`auto` when you leave the mode unset in all of these places.

Use `default` or `bypassPermissions` for Codex. With pi, use `plan` to enable only the read tool. If
you use `dontAsk` or `bypassPermissions`, or leave the mode unset, pi runs with the selected tools
and asks for no approvals.

### Codex sessions that take messages

To send messages to Codex from another session, set `"appServer": true` on a Codex entry, reload,
and start a new local terminal session with that entry. On a remote target, atc starts a regular
Codex terminal session without App Server messaging. See
[message delivery](../../architecture/sessions/message-delivery.md).

## Run pi headlessly

1. Add a `pi` entry with a model from pi's catalog in `<provider>/<model id>` form. You can supply
   `model` on the spawn request instead. atc refuses to start pi without a model.

   ```json
   {
     "agents": {
       "pi": {
         "model": "anthropic/claude-opus-5-5",
         "effort": "medium",
         "permissionMode": "plan",
         "apiKeyHelper": "~/.local/bin/pi-key"
       }
     }
   }
   ```

2. For a local session, point `apiKeyHelper` at a command that prints the model provider's
   credential. For an imp with a broker, select [credential profiles](./brokered-credentials.md)
   with `auth.profiles`. If you configure `auth` without a helper, use a target with a broker. If
   the first turn fails to sign in, check that the credential matches the provider in `model`.
3. [Reload](#reloading-without-a-restart), then call `session.spawn` with `"agent": "pi"`,
   `"mode": "headless"`, a working directory and a prompt. Expect atc to queue the first turn. Use a
   target that supports headless sessions. atc refuses to start pi in terminal mode. See
   [turns](../../architecture/sessions/turns.md).

## Gateways

1. Add a Claude profile with the provider's Anthropic-compatible endpoint in `baseURL`. For local
   sessions, set `apiKeyHelper` to a command on the daemon's machine that prints the credential.
   Replace the example endpoint and helper with your own.

   ```json
   {
     "agents": {
       "claude": {},
       "claude-gateway": {
         "kind": "claude",
         "label": "Claude Gateway",
         "mark": "g",
         "baseURL": "https://models.example.com/anthropic",
         "apiKeyHelper": "~/.local/bin/gateway-key"
       }
     }
   }
   ```

   To use a broker on an imp, follow [brokered gateways](./brokered-gateways.md). For GitHub access,
   select a
   [`github` or `github-app` profile](./brokered-credentials.md#give-a-session-github-access).
   Choose the GitHub credential for the whole imp. atc limits `github-app` grants to the workspace
   repo's owner, and by default to the workspace repo. Use the same credential binding for any
   sub-session that shares the imp. Configure GitHub access and the agent's
   [permission mode](#set-the-permission-mode) separately. See
   [Provisioning a guest](../../architecture/access/runtime-credentials.md#provisioning-a-guest).

2. If you use a hook to answer Claude Code permission prompts, put this object in `settings` on the
   gateway entry. Point the command at your permission classifier on the session host. Only sessions
   using that profile load the hook from this entry.

   ```json
   {
     "hooks": {
       "PermissionRequest": [
         {
           "matcher": ".*",
           "hooks": [{ "type": "command", "command": "~/.local/bin/classify-permission" }]
         }
       ]
     }
   }
   ```

   If the session still prompts, check that the command runs on the session host and that you
   started the session with the gateway entry.

3. [Reload](#reloading-without-a-restart) and select **Claude Gateway** for a new session. Send a
   prompt to check the endpoint and credential before using the profile for work.

## Load a Claude Code plugin

1. Add the plugin folder to `pluginDirs` on your Claude entry. You can use a gateway entry. Use an
   absolute path or one beginning with `~/` on the daemon's machine. For one session, pass
   `pluginDirs` on the spawn request instead. atc loads folders from both lists if you set both.
2. [Reload](#reloading-without-a-restart) and launch on a local target. If atc refuses the launch,
   check that every path points to a directory and that none contains a `..` segment. For a remote
   target, select an entry without plugin folders and omit them from the spawn request.

## Reloading without a restart

1. Save the config, then run this command on the daemon's machine to apply your changes.

   ```bash
   kill -HUP "$(cat "${XDG_RUNTIME_DIR:-$HOME/.local/state/atc}/atc-daemon.pid")"
   ```

2. Check the daemon log and start a new session to test the profile. If an entry fails validation,
   the daemon logs the problem and applies the entries that passed. If a profile disappears, fix its
   entry and reload the config. If the whole file is missing, unreadable, or malformed, the daemon
   keeps its active config. See
   [reloaded settings](../../architecture/execution/config-reload.md#reloaded-settings) and
   [which settings a session uses](../../architecture/execution/config-reload.md#session-adapters).

## Migrating from the old keys

1. Run `atc config migrate` to preview the converted config. Check stderr for entries the command
   skips. If you use `agents` alongside old agent keys, move the old entries into `agents` by hand
   and remove the old keys.
2. To apply the previewed migration, run `atc config migrate --write`. The command backs up the
   original next to the config file before it rewrites the file. Use `--file <path>` with either
   command to work on a different file.
3. If you migrated sources, [restart the daemon](../using-atc.md#restarting-the-daemon). If you
   migrated only agents, [reload](#reloading-without-a-restart). Start a session with a migrated
   agent to check the migration.
