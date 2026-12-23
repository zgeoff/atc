# Targets

Add a named target to run sessions on another machine while keeping local sessions available. Check
your imp target by launching a repository workspace on it. If you run guests with another provider,
follow the [Docker guide](./docker-targets.md) or the [Sprites guide](./sprites-targets.md).

## imp targets

1. Choose a name prefix for this target. On a shared impd, scope the daemon's token to that prefix.
   For example, use `harness-` as the prefix and `harness-*` as the token's imp pattern. Put the
   token in a file the daemon can read.
2. Merge the example into `~/.config/atc/config.json` on the daemon host. Use your impd URL and the
   token file path. Keep the `local` entry and any other targets you use. To launch on the daemon's
   machine when no target is requested or granted, set `defaultTarget` to `local`.

   ```json
   {
     "targets": {
       "local": { "provider": "local-pty" },
       "box": {
         "provider": "imp",
         "url": "http://impd.tail:7070",
         "impPrefix": "harness-",
         "tokenFile": "/etc/atc/imp-token"
       }
     },
     "defaultTarget": "local"
   }
   ```

   If the daemon gets the token through its environment, replace `tokenFile` with
   `"tokenEnv": "IMP_TOKEN"`. Set `IMP_TOKEN` in the daemon's environment before starting the
   daemon.

3. Add any [clone trust](#clone-trust), [clone mirror](#clone-mirror), or
   [session variables](#session-variables) settings you need. Restarting the daemon can interrupt
   running turns. To load the target settings, run `atc daemon restart` if you run the daemon
   without a service manager. Otherwise, restart the daemon through its service manager.
4. In atc, press `n`, choose an agent and a repository, and select `box` in the target picker.
   Finish [spawning the session](../using-atc.md#spawning-a-session). Check that the session starts
   on `box`. If `box` is missing from the picker, check the agent's `spawnTargets` in `agents.list`.
   If you want to use the target from a remote client,
   [grant the client access](../remote-mcp.md#grant-connector-access-to-targets).

If you cannot start on `box`, check the daemon's startup log or `targetErrors` in `agents.list`. Fix
the reported config problem and restart the daemon. If the token file is the problem, check that the
file contains a token and that the daemon's user can read the file. If impd refuses access, check
that the token covers the configured prefix. If impd reports no guest scratch folder, upgrade impd
or set `guestDir` to a directory inside the guest. See
[Execution targets](../../architecture/execution/targets.md) if a session stopped working after a
target change or you need to check what a headless launch requires.

### Rotate an impd token under systemd

1. To have systemd deliver the token, set `LoadCredential` in the daemon unit's service section.

   ```ini
   [Service]
   LoadCredential=imp-token:/etc/atc/imp-token
   ```

2. Set `tokenFile` to the path where systemd delivers the token. For a system unit named
   `atc-daemon.service`, use `"tokenFile": "/run/credentials/atc-daemon.service/imp-token"`. Reload
   the unit definition and restart the unit to make the credential available.
3. To rotate the token, replace the contents of `/etc/atc/imp-token` and restart the unit so systemd
   delivers the new token. If the daemon reads the token file directly, replace that file. The
   running daemon reads the new token on its next request to impd. If requests fail after rotation,
   check the file and the token's imp pattern.

## Skills from clients

Let a client that reaches the daemon under a grant, such as a service at the gateway, name skill
folders on the daemon's host when it starts a session on an imp target. atc refuses each folder you
haven't listed for the target.

1. In the target's entry, list the folders that hold the skills. Use absolute paths or paths
   starting with `~/`.

   ```json
   "skillsRoots": ["/srv/shared-skills"]
   ```

   Every client with a grant for the target can copy any skill below these folders into its session,
   so list only folders that hold skills you'd share with all of them. If a folder holds a link to a
   skill somewhere else, atc follows the link.

2. Restart the daemon. Start a session from the client with a skill below one of the folders, such
   as `/srv/shared-skills/review`. If atc answers `unauthorized`, compare the skill's path with the
   list.

When you remove a folder from the list, forget each session that a client started with a skill from
it. atc copies a session's skills again when the session wakes or starts a headless turn.

You don't need `skillsRoots` for the skills in an [agent's `skills`](./agents.md), for your own
sessions, or for a target on the daemon's machine.

## Clone trust

1. Decide whether you trust the repository's configuration and helpers. When you trust a clone for
   Claude on an imp, you also approve the project's MCP servers in `.mcp.json`.
2. To trust one clone, pass `trustClonedWorkspace: true` with a `workspace` source to
   `session.spawn` or `atc_session_spawn`. Use stock Claude locally, or use
   [brokered Claude or a Claude gateway](./brokered-credentials.md) or
   [brokered Codex](./codex-subscription.md) on an imp. atc trusts the verified clone root for the
   launch. For local Claude, approve the project's MCP servers separately when Claude asks.
3. To make trust the default for a target, set `trustClonedWorkspace` to `true` in its entry. If you
   change this setting, atc can block operations on sessions bound to the old configuration. For an
   API or MCP launch in an existing directory, pass `trustClonedWorkspace: false`. With trust
   enabled and no workspace source, atc refuses the launch.

## Clone mirror

1. Add the mirror service's absolute Unix socket path to the imp target.

   ```json
   "cloneMirror": { "socket": "/run/clone-mirror/rpc.sock" }
   ```

   Use a service that implements `@atcx/contract/clone-mirror`. Restrict socket access to the daemon
   and the service because atc sends the request without credentials.

2. Restart the daemon. Spawn a session on the target from a Git source without a clone credential.
   If atc
   [clones without the mirror](../../architecture/execution/workspaces.md#checkout-and-verification),
   check the daemon log.

## Session variables

1. Add `sessionEnv` to the imp target for paths or other settings that differ inside the guest. In
   this example, set `NOTES_DIR` to a path the agent can read inside the imp.

   ```json
   "sessionEnv": { "NOTES_DIR": "/scratch/notes" }
   ```

   If you also set `NOTES_DIR` in the [agent's `env`](./agents.md), atc uses the `sessionEnv` value
   on that target. If the daemon refuses a key, use a name that neither atc nor the broker reserves.
   Give each variable a string value.

2. Restart the daemon to load the new values. Start a session on the target to use them. Running
   agents keep their current environment.
