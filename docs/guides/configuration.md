# Configuration

Edit `~/.config/atc/config.json` for the account that runs atc. If atc cannot find its main config,
it tries to create the file with starter settings. After your first run, add or update the JSON keys
you need. For a remote setup, edit session settings on the daemon host and connection settings on
the client host.

## Reload, restart, or migrate

Send the daemon `SIGHUP` to reload `agents`, the `authProfiles` those agents use, and `hooks`. To
change `defaultTarget` with the same signal, choose a target the daemon loaded at startup. Check the
daemon log after sending the signal. If atc cannot read or parse the file, the daemon keeps its
active config. The daemon can apply valid agent entries and drop an invalid entry from the spawn
picker. See the [reload command](./configuration/agents.md#reloading-without-a-restart) and
[daemon config reload](../architecture/execution/config-reload.md).

To apply changes to `sources`, `workspaces`, `targets`, `principals`, or `restoreFleetOnRestart`,
[restart the daemon](./using-atc.md#restarting-the-daemon). Reopen the terminal client to apply
client settings and restart the HTTP MCP server to apply `mcpHTTP` settings.

If your config uses old agent or source keys, run `atc config migrate` to preview the conversion.
Follow [the migration steps](./configuration/agents.md#migrating-from-the-old-keys) to save the
converted config.

## Agents and credentials

Set `agents` to an object keyed by agent ID. Use a separate ID for each profile you want to pick
when you start a session, including each Claude-compatible gateway. The starter file has a
`claude` entry. See [agents and gateways](./configuration/agents.md).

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
- In `gitCredentials`, list the environment variables you can reference for Git credentials when
  you spawn a session. Under each variable, use `hosts` to list where atc can send that variable's
  value.
- Set `root` for the shared checkout directory and `targets` for checkout directory overrides keyed
  by target ID.
- Set `cleanup.enabled` to control automatic cleanup when you forget a session. Set `cleanup.check`
  to control whether atc checks a checkout for local work before removing it.

## Targets and fleet restore

Set `targets` to an object keyed by target ID. Set a `provider` for each target and pass provider
settings in `options`. If you omit the map, atc supplies the built-in `local` target. See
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

Set `hooks` to run commands on daemon events. Under each event name, list entries with a `command`,
an optional `directory` filter, and an optional `timeout` in milliseconds. See
[daemon hooks](./events.md#daemon-hooks). To set up agent reports for Grok or Codex, follow
[Grok and Codex hooks](./using-atc.md#grok-and-codex-hooks).

## Named daemons and target grants

Set `daemons` on the client to reach daemons on other hosts. Run `atc` to open them alongside the
local daemon. Run `atc --daemon studio` to open only `studio` or `atc mcp --daemon studio` to
connect MCP to `studio`. See
[opening every daemon at once](./using-atc.md#opening-every-daemon-at-once).

Merge entries like these into the client's config.

```json
{
  "daemons": {
    "studio": {
      "address": "100.64.0.7:8415",
      "principal": "review-desk",
      "tokenFile": "~/.config/atc/studio-token"
    },
    "lab": {
      "address": "lab.example.com:8415",
      "principal": "review-desk",
      "tokenCommand": ["cat", "/srv/atc-tokens/lab"]
    }
  }
}
```

- Give each daemon a name of up to 31 characters. Start with a lowercase letter and use lowercase
  letters, digits, or hyphens for the rest.
- Set `address` to the listener's `<host>:<port>`. Put brackets around an IPv6 address. See
  [starting the daemon listener](./gateway.md#the-daemon-listener).
- Set `principal` to the caller ID listed on the remote daemon.
- Set exactly one token source. Use `tokenFile` for an absolute path or a path under `~/` to a file
  containing one token accepted by the listener. Use `tokenCommand` for a program and its arguments
  as an array. atc runs the program without a shell and reads one token from stdout.

On the remote daemon, set `principals` to grant each caller access to named targets. For example,
grant `review-desk` access to `local` and an existing `review` target, and give `guest-desk` an
empty grant.

```json
{
  "principals": {
    "review-desk": { "targets": ["local", "review"] },
    "guest-desk": { "targets": [] }
  }
}
```

Restart the daemon after editing its grants. To grant access to an HTTP connector, follow
[granting connector access](./remote-mcp.md#grant-connector-access-to-targets). See
[Request authority](../architecture/access/request-authority.md#daemon-connection-and-target-grants)
for how atc applies target grants to requests and session visibility.

## Terminal client

To change the session list shortcut from `Ctrl-Space`, replace the `leader` value with a string such
as `"ctrl-]"`. Set `keymap` to `"vim"` or `"standard"` for text fields and lists. Set `animations`
to `false` to turn off transitions. Set `list.grouping` to `"flat"`, `"repo"`, or `"place"` to
choose the initial session list grouping. See [using atc](./using-atc.md#the-session-list) for the
shortcut and [text field keys](./using-atc.md#vim-keys-in-a-text-field) for the keymap.

## HTTP MCP server

Set `mcpHTTP` on the host where you run `atc mcp --http`. Use `publicURL` for the public origin and
`host` and `port` for the listener. For a proxy, use `allowedHosts` for additional accepted `Host`
values and `trustForwardedFrom` for proxy addresses whose forwarded client IP atc trusts in security
logs. Use `allowedOrigins` for pages that can open the live terminal. See
[proxy and listener setup](./remote-mcp.md#start-the-mcp-server) and
[watching a terminal in a browser](./remote-mcp.md#watch-a-terminal-in-a-browser).

If you put an HTTPS proxy in front of the default loopback listener, set the proxy's public origin
in `publicURL`.

```json
{
  "mcpHTTP": { "publicURL": "https://mcp.example.com" }
}
```
