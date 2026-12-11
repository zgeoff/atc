# Configuration

atc reads `~/.config/atc/config.json` and creates it with defaults on first run:

```json
{
  "agents": { "claude": {} },
  "sources": { "dirs": { "roots": [] }, "github": {}, "git": {} },
  "workspaces": {
    "gitTransports": ["https", "ssh"],
    "root": null,
    "targets": {}
  },
  "hooks": {},
  "leader": "ctrl-space",
  "restoreFleetOnRestart": true,
  "animations": true,
  "keymap": "vim",
  "list": { "grouping": "flat" }
}
```

| Field                   | Default                | Meaning                                                                                                                                                    |
| ----------------------- | ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `agents`                | `{ claude: {} }`       | The agents atc offers, keyed by agent id. The [agents guide](./configuration/agents.md) covers the fields of an entry.                                     |
| `sources`               | see above              | The workspace sources the spawn picker offers, keyed by source id. The [sources guide](./configuration/workspaces.md#sources) covers it.                   |
| `authProfiles`          | unset                  | Credential references an agent's `auth` selects from. The [brokered credentials guide](./configuration/brokered-credentials.md) covers them.               |
| `hooks`                 | `{}`                   | Commands the daemon runs on wire events — the [events guide](./events.md#daemon-hooks) covers them.                                                        |
| `leader`                | `"ctrl-space"`         | The overlay toggle: `ctrl-space`, `ctrl-` plus a letter, or `ctrl-` plus one of `\` `]` `^` `_`.                                                           |
| `targets`               | unset                  | Where sessions run, keyed by target id. The [targets guide](./configuration/targets.md) covers it.                                                         |
| `defaultTarget`         | unset                  | The target a spawn without a target runs on.                                                                                                               |
| `workspaces`            | see above              | Where workspaces land. `workspaces.targets` sets a root per target, apart from `targets`. The [workspaces guide](./configuration/workspaces.md) covers it. |
| `restoreFleetOnRestart` | `true`                 | Whether the daemon restores the fleet by itself after a restart. The [fleet restore](#fleet-restore) section covers it.                                    |
| `animations`            | `true`                 | Whether the TUI animates its transitions. `false` makes each one instant. A spinner shows state, so it keeps turning.                                      |
| `keymap`                | `"vim"`                | The keys of the TUI's text fields and picker lists: `vim` or `standard`. The [keymap](#keymap) section covers it.                                          |
| `list`                  | `{ grouping: "flat" }` | How the session list starts: `grouping` is `flat`, `repo` or `place`. `g` in the list cycles through them until the TUI exits.                             |
| `daemons`               | unset                  | Daemons on other hosts that `atc`, `atc --daemon <name>` and `atc mcp --daemon <name>` reach. The [remote daemons](#remote-daemons) section covers it.     |

## Guides by task

This guide covers the keys that stand alone. One guide covers each other task:

- [Sources and workspaces](./configuration/workspaces.md): the `sources` map, the migration from the
  old source keys, the git transports a spawn may fetch over, the credentials it may name, and where
  a cloned workspace lands.
- [Targets](./configuration/targets.md): where sessions run, clone trust, and the options of an imp
  target.
- [Docker targets](./configuration/docker-targets.md): running sessions in containers on the
  daemon's own machine, and storing the Claude token they share.
- [Sprites targets](./configuration/sprites-targets.md): running Claude sessions in Fly.io sprites,
  with a Sprites connector that holds the credential.
- [Principals](./configuration/principals.md): which targets each remote client may use.
- [Agents and gateways](./configuration/agents.md): the `agents` map, gateways to Claude-compatible
  backends, and the migration from the old agent keys.
- [Brokered credentials](./configuration/brokered-credentials.md): the `authProfiles` that impd's
  credential broker applies.
- [Brokered gateways](./configuration/brokered-gateways.md): a gateway that signs in through the
  broker on an imp.
- [Claude subscription on imps](./configuration/claude-subscription.md): a stock Claude entry that
  signs in with a subscription token impd holds, and the config bundle it copies.
- [Tools in a Claude subscription session](./configuration/subscription-tools.md): MCP servers and
  API keys whose credentials impd holds.
- [Codex subscription on imps](./configuration/codex-subscription.md): a Codex entry that signs in
  with a ChatGPT sign-in impd holds.
- [Attention hooks](./configuration/hooks.md): the hooks Grok and Codex take from your own config.

## Leader

Pick a different leader when `Ctrl-Space` is taken on your machine — Raycast on macOS claims it, and
`ctrl-]` is a replacement that no common terminal, multiplexer, or OS shortcut wants. An unknown or
reserved value falls back to the default.

## Keymap

`keymap` picks the keys of every text field in the TUI and of the picker's lists. With `"vim"`, the
default, a field starts in insert mode, and `Esc` moves it to normal mode, where the vim motions,
operators and `u` work. A value other than `"vim"` or `"standard"` leaves the TUI on `"vim"`, and
the daemon logs the problem at start-up. Restart `atc` after you change the setting.

With `"vim"`, `Esc` on a picker step takes two presses to go back: the first leaves insert mode, and
the hint then starts with `NORMAL`. Set `"keymap": "standard"` to keep one press per step, the
readline keys that atc had before the vim keymap. The
[using atc guide](./using-atc.md#vim-keys-in-a-text-field) lists the keys of each keymap.

## Fleet restore

With `restoreFleetOnRestart` on, the daemon restores the stored fleet once per start, after it is
listening and only when the fleet holds sessions. A restart from an update, a crash, or a reboot
brings every session back without a keypress. Each restored terminal starts at 80x24 until the first
client attaches and resizes it. The restore is the one `Shift+R` on the home screen runs: terminals
attach one at a time in recency order, and a `Shift+R` pressed while that stagger runs joins it and
starts nothing more.

Set `restoreFleetOnRestart` to `false` to leave the stored sessions out of the list until you press
`Shift+R`.

A config that still sets `resumeInterruptedTurns` loads with a warning from `atc daemon`, and atc
ignores the key. `atc config migrate` drops it.

## Remote daemons

The `daemons` key lists daemons on other hosts. `atc` opens them beside your local daemon,
`atc --daemon <name>` opens one alone, and `atc mcp --daemon <name>` serves one as MCP tools. Each
key is a name: a lowercase letter followed by lowercase letters, digits, or hyphens:

```json
{
  "daemons": {
    "box": {
      "address": "100.64.0.7:8415",
      "principal": "laptop",
      "tokenFile": "~/.config/atc/box-token"
    },
    "lab": {
      "address": "lab.example.ts.net:8415",
      "principal": "laptop",
      "tokenCommand": ["op", "read", "op://example/lab-daemon/token"]
    }
  }
}
```

| Field          | Meaning                                                                                              |
| -------------- | ---------------------------------------------------------------------------------------------------- |
| `address`      | the `<host>:<port>` of the remote daemon's `--listen` listener, with an IPv6 host in brackets        |
| `principal`    | the principal atc acts as, which the remote daemon's own `principals` key must list                  |
| `tokenFile`    | an absolute or `~` path to a file that holds one token from the remote daemon's token file           |
| `tokenCommand` | a command, as an array run without a shell, that prints that token, such as a password manager's CLI |

Plain `atc` opens every entry beside the local daemon, in the order the entries appear in the file,
and shows their sessions in one list
([opening every daemon at once](./using-atc.md#opening-every-daemon-at-once)). Each entry connects
as its own `principal`, and atc reads the token again on each retry of a refused entry.

Set exactly one of `tokenFile` and `tokenCommand`. atc refuses an entry that holds the token itself
under `token`, so the config file never holds a credential. The remote daemon serves a TCP request
only as a principal its config lists, and atc sees the sessions on the targets that principal may
use. Under `atc mcp --http --daemon <name>`, each OAuth client acts as its own principal as well, so
the remote daemon's `principals` key must list every client that connects
([remote callers](../architecture/remote/mcp.md#remote-callers)).
[Principals](./configuration/principals.md) covers what a principal may do, and
[the daemon listener](./gateway.md#the-daemon-listener) covers starting the remote daemon with a
listener and a token file.

## Remote MCP

`atc mcp --http` reads the `mcpHTTP` section, and nothing else in atc does. Command-line flags win
over it: `--host` over `host`, `--port` over `port`, `--public-url` over `publicURL`.
`--allowed-origin` adds to `allowedOrigins`.

```json
{
  "mcpHTTP": {
    "publicURL": "https://mcp.example.com",
    "host": "127.0.0.1",
    "port": 8414,
    "allowedHosts": [],
    "trustForwardedFrom": [],
    "allowedOrigins": []
  }
}
```

| Field                | Default     | Meaning                                                                                                                                                                                                                     |
| -------------------- | ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `publicURL`          | none        | the origin clients reach the server at; https unless the host is loopback, with no path. Without it, the origin is `http://127.0.0.1:<port>`                                                                                |
| `host`               | `127.0.0.1` | the address the server binds; an address beyond loopback needs an https `publicURL`, since atc does not terminate TLS                                                                                                       |
| `port`               | `8414`      | the port the server binds, from 1 to 65535                                                                                                                                                                                  |
| `allowedHosts`       | `[]`        | further `Host` header values to accept, for a proxy that rewrites `Host`                                                                                                                                                    |
| `trustForwardedFrom` | `[]`        | the proxy addresses whose `CF-Connecting-IP` header security events mark `trusted`, each written as the socket reports the proxy's address ([the forwarded address](../architecture/remote/oauth.md#the-forwarded-address)) |
| `allowedOrigins`     | `[]`        | the origins whose pages may open a session's [live terminal](../architecture/remote/live-terminal.md)                                                                                                                       |

Clients are not config: add each one with `atc clients add`, which prints the client ID the
connector needs, and list that client ID in the [principals](./configuration/principals.md) key.
ChatGPT returns to `https://chatgpt.com/connector_platform_oauth_redirect`, and Claude returns to
`https://claude.ai/api/mcp/auth_callback` or `https://claude.com/api/mcp/auth_callback`.
[Remote MCP](./remote-mcp.md#adding-a-client) covers clients, the approval flow, and the checks.

## State locations

Daemon state lives in `~/.local/state/atc/` — the
[architecture overview](../architecture/overview.md#data) covers the files. The daemon's sockets and
pid file sit in `$XDG_RUNTIME_DIR`, and `daemon.json` in the state directory holds their paths for a
client whose environment lacks that variable.

## Environment

atc takes its environment from the process that starts it: a shell, a systemd unit, or an MCP client
entry. A release binary never reads a `.env` file, so a `~/.env` line does not reach the daemon or
the sessions it starts. A variable that the starting process exports reaches atc, a stale one
included. Run from source with `bun packages/app/src/cli.ts`, atc follows Bun's runtime default and
loads a `.env` file from its working directory.
