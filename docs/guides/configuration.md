# Configuration

Edit `~/.config/atc/config.json` for the account that runs atc. If atc cannot find its main config,
it tries to create the file with starter settings. After your first run, add or update the JSON keys
you need. For a remote setup, edit session settings on the daemon host and connection settings on
the client host.

## Reload or restart

Check [which settings reload](../architecture/execution/config-reload.md#reloaded-settings) before
you [send `SIGHUP`](./configuration/agents.md#reloading-without-a-restart) or
[restart the daemon](./using-atc.md#restarting-the-daemon). Reopen the terminal client to apply
client settings.

## When an upgrade renames a setting

Start the new version with your old config. atc reads each old setting under its new name, and
updates the file for you when you start the terminal client, the MCP server or the daemon. Look in
your terminal, or in the daemon log, for the settings atc changed and the path of the copy it kept
of your old file. The terminal client shows these lines after you quit it.

If atc cannot write the file, it leaves the file alone and lists the old and new names in the same
place at each start. Use the list to update the file at its source, such as your dotfiles repo or
your Nix config.

If you set a setting under both its old and its new name, atc refuses the whole file. Copy any value
you still need to the new name, then delete the old one that the error names.

## Agents and credentials

Set `agents` to an object keyed by agent ID. Use a separate ID for each profile you want to pick
when you start a session, including each Claude-compatible gateway. The starter file has a `claude`
entry. See [agents and gateways](./configuration/agents.md).

Define named credential profiles in the `authProfiles` object. Select a profile through `auth` in
the agent entry. Follow the guide for your setup.

- [Brokered credentials](./configuration/brokered-credentials.md) for secrets supplied by impd.
- [Brokered gateways](./configuration/brokered-gateways.md) for a Claude gateway that signs in
  through impd.
- [Claude subscription on imps](./configuration/claude-subscription.md) to sign in with your
  subscription and use your Claude settings on the imp.
- [Tools in a Claude subscription session](./configuration/claude-subscription.md#add-tools) for MCP
  servers and API keys.
- [Codex subscription on imps](./configuration/codex-subscription.md) for ChatGPT sign-in on a
  remote Codex session.

## Sources and workspaces

Set `sources` to choose the directories, GitHub repositories, and Git URLs users can pick when they
spawn a session. Include each source you want to keep. See
[source setup and examples](./configuration/workspaces.md#sources).

Set `workspaces` to control Git access, checkout locations, and cleanup. See
[sources and workspaces](./configuration/workspaces.md).

- Set `gitTransports` to the Git URL schemes atc can use.
- In `gitCredentials`, list the environment variables you can reference for Git credentials when you
  spawn a session. Under each variable, use `hosts` to list where atc can send that variable's
  value.
- Set `root` for the shared checkout directory and `targets` for checkout directory overrides keyed
  by target ID.
- Set `cleanup.enabled` to control automatic cleanup when you forget a session. Set `cleanup.check`
  to control whether atc checks a checkout for local work before removing it.

## Targets and fleet restore

Set `targets` to an object keyed by target ID. Put settings such as `image` beside `provider`. If
you omit the map, atc supplies the built-in `local` target. See
[targets and imp setup](./configuration/targets.md),
[Docker targets](./configuration/docker-targets.md), and
[Sprites targets](./configuration/sprites-targets.md).

Set `defaultTarget` to the ID to use when a spawn request omits a target. If you leave
`defaultTarget` unset, atc uses `local` when that ID is available. If your target map has no `local`
entry, set a default or name a target in each spawn request.

Set `restoreFleetOnRestart` to `false` to skip automatic fleet restore on daemon startup. To restore
saved sessions yourself, press `Shift+R` on the home screen. See
[restarting the daemon](./using-atc.md#restarting-the-daemon).

## Hooks

Set `hooks` to [run commands on daemon events](./events.md#daemon-hooks). For agent reports, see
[Grok and Codex hooks](./using-atc.md#grok-and-codex-hooks).

## Named daemons and target grants

Set `daemons` to [connect to remote daemons](./using-atc.md#opening-every-daemon-at-once) and
`principals` to [grant access to targets](./remote-mcp.md#grant-connector-access-to-targets). Use
`atc mcp --daemon <name>` for stdio MCP on a named daemon.

## Terminal client

To change the session list shortcut from `Ctrl-Space`, replace the `leader` value with a string such
as `"ctrl-]"`. Set `keymap` to `"vim"` or `"standard"` for text fields and lists. Set `animations`
to `false` to turn off transitions. Set `list.grouping` to `"flat"`, `"repo"`, or `"place"` to
choose the initial session list grouping. See [using atc](./using-atc.md#the-session-list) for the
shortcut and [text field keys](./using-atc.md#vim-keys-in-a-text-field) for the keymap.

## HTTP MCP server

Set `mcpHTTP` to [configure the HTTP listener and proxy](./remote-mcp.md#start-the-mcp-server) or
[allow access to the terminal from a browser](./remote-mcp.md#watch-a-terminal-in-a-browser).
