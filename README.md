<div align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/atc-dark.png">
    <img src="./docs/assets/atc-light.png" alt="atc" width="256">
  </picture>

  <p>
    <a href="https://github.com/zgeoff/atc/releases/latest"><img src="https://img.shields.io/github/v/release/zgeoff/atc" alt="latest release"></a>
    <a href="./LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue" alt="MIT license"></a>
  </p>

  <p>
    <a href="./docs/README.md">Documentation</a> •
    <a href="./docs/guides/using-atc.md">Using atc</a> •
    <a href="./docs/guides/configuration.md">Configuration</a>
  </p>
</div>

**atc** runs your coding agents in a daemon, on as many machines as you like. Watch and steer them
from a TUI, script them from a shell or the client, and let them work together over MCP.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/hero-dark.svg">
  <img src="./docs/assets/hero-light.svg" alt="An animated diagram of atc. You ask an orchestrator on your laptop for an orders page, and it spawns builder-ui on a sprite. builder-ui asks builder-api, on an imp microVM, what the API returns. When builder-ui needs approval to deploy, the request rises through the atc gateway into your inbox. You clear it, and builder-ui deploys a preview." width="1000">
</picture>

## Install

```sh
# macOS
brew install zgeoff/tap/atc

# Linux
curl -fsSL https://raw.githubusercontent.com/zgeoff/atc/main/install.sh | sh
```

atc needs `claude`, `codex` or `grok` on your PATH, and Codex and Grok need
[atc's hooks](./docs/guides/using-atc.md#grok-and-codex-hooks).

## Usage

### The TUI

Start the daemon and open the TUI:

```sh
atc
```

Press `n` to spawn a session, `Ctrl-Space` for the list, and `?` for the keys. Quit the TUI and your
sessions keep running.

### Agents that drive agents

Give an agent the whole fleet, or another machine's:

```sh
claude mcp add --scope user atc -- atc mcp
claude mcp add --scope user atc-box -- atc mcp --daemon box
```

Then ask it:

> start a builder on the cloud box for each issue in this milestone, merge each PR once CI is green
> and its review is clean, and tell me only when one needs a decision

Each builder becomes a session in your TUI, so you can jump into any of them.

### From the shell

Message a session from anywhere:

```sh
atc send reviewer "Is the migration safe to run?" --wait
```

Ping your phone when an agent needs you:

```sh
atc events |
  jq --unbuffered -r 'select(.ev == "SessionState" and .session.state == "blocked") | .session.name' |
  while read -r name; do ntfy publish me "$name is waiting on you"; done
```

### From code

Hand a stuck cloud agent to your orchestrator:

```ts
import { connect } from '@atcx/client';

await using local = await connect();
await using cloud = await connect({ address, token, principal });

const listed = await local.session.list({});

const orchestrator = listed.sessions.find((session) => session.name === 'orchestrator');

for await (const event of cloud.events()) {
  if (event.ev !== 'SessionState' || event.session.state !== 'blocked') {
    continue;
  }

  const text = `cloud ${event.session.name} is stuck. Unblock it or tell me.`;

  await local.session.message({ session: orchestrator.id, text });
}
```

## Features

- **Gateway:** [atc-gateway](./docs/guides/gateway.md) federates several daemons behind one OAuth
  MCP endpoint, so a hosted assistant can drive them all. The TUI shows
  [every daemon in your config](./docs/guides/using-atc.md#opening-every-daemon-at-once) in one
  list.
- **Targets:** Run sessions
  [locally, in Docker, on imp microVMs (VMs that impd hosts) or on Sprites (persistent Linux VMs on Fly.io)](./docs/guides/configuration/targets.md).
  Imps and sprites sleep when you stop their sessions, and reviving them wakes them where they left
  off.
- **MCP server:** Agents can spawn, read, message and unstick each other, over
  [stdio](./docs/guides/using-atc.md#agents-that-drive-agents) locally or over
  [HTTP with OAuth](./docs/guides/remote-mcp.md) for a hosted assistant.
- **Events:** Every state change, message and note streams to
  [`atc events`, a socket and your daemon hooks](./docs/guides/events.md). Add `--pretty` to
  `atc events` for one readable line per event. A hosted assistant can subscribe by
  [webhook](./docs/architecture/requests/event-delivery.md#webhook-subscriptions) and resume from
  the [event trail](./docs/architecture/requests/event-delivery.md#the-daemon-event-trail).
- **Workspaces:** Spawn a session on a [fresh clone](./docs/guides/configuration/workspaces.md) of
  any branch. Forget the session and atc cleans up after itself.
- **Scoped access:** Each client sees only the
  [targets you grant it](./docs/guides/remote-mcp.md#grant-connector-access-to-targets), with granular scopes.
- **Brokered credentials:** On imps and sprites,
  [credentials](./docs/guides/configuration/brokered-credentials.md) are added to each request
  outside the VM, so your agent never holds them.

## Documentation

[TypeScript packages and examples](./docs/guides/typescript.md).

atc creates `~/.config/atc/config.json` on first run. Read the
[configuration guide](./docs/guides/configuration.md) for each key, and [docs/](./docs/README.md)
for how atc works, the guides and the runbooks.
