<div align="center">
  <h1>atc documentation</h1>

  <p>How atc works, how to use it, and how to develop and release it.</p>

  <p>
    <a href="./architecture/overview.md">Architecture</a> •
    <a href="#guides">Guides</a> •
    <a href="#runbooks">Runbooks</a> •
    <a href="../AGENTS.md">Agent Guidelines</a>
  </p>
</div>

## Architecture

- [Architecture overview](architecture/overview.md) — Follow a request through atc's processes and
  hosts, and see where atc stores state.
- [Session recovery](architecture/sessions/recovery.md) — The daemon saves the fleet, replaces
  itself and restores sessions.
- [Agent integration](architecture/sessions/agent-integration.md) — Adapters launch and instrument
  agents, and the daemon handles hook reports, terminal status and session names.
- [Session turns](architecture/sessions/turns.md) — The daemon queues, starts and settles terminal
  and headless turns, and switches between modes.
- [Terminal attachment](architecture/sessions/terminal-attachment.md) — Clients share a terminal
  size, attach or watch, and recover missed output.
- [Message delivery](architecture/sessions/message-delivery.md) — Follow a message from the durable
  inbox through an agent bridge to acknowledgement and settlement.
- [Transcripts](architecture/sessions/transcripts.md) — The daemon matches sessions to logs, reads
  pages from the execution host or its own store, and exports logs.
- [Execution targets](architecture/execution/targets.md) — The daemon binds each session to a target
  and checks the target's identity and capabilities.
- [Workspaces](architecture/execution/workspaces.md) — The daemon creates and verifies a working
  directory, records its path and checks it before removal.
- [Daemon config reload](architecture/execution/config-reload.md) — Check which settings the daemon
  can reload, when sessions pick up new adapters and which changes need a restart.
- [Request authority](architecture/access/request-authority.md) — Trace caller identity and grants
  through sockets, HTTP, the gateway and session bridges.
- [Runtime credentials](architecture/access/runtime-credentials.md) — The daemon provisions, rebinds
  and revokes brokered credentials for guests. It checks the binding before launch.
- [API compatibility](architecture/requests/api-compatibility.md) — Clients and servers check
  versions and features across releases.
- [Daemon routing](architecture/requests/daemon-routing.md) — The TUI and gateway find a session's
  daemon, and the gateway reports partial fleet results.
- [Request idempotency](architecture/requests/idempotency.md) — The gateway binds a key to one
  daemon. A retry can recover the answer once that daemon records completion.
- [Event delivery](architecture/requests/event-delivery.md) — Follow durable events through reads,
  streams and webhooks, and see how cursors advance after failures.
- [The TUI compositor](architecture/tui/compositor.md) — The TUI layers views, diffs frames,
  reserves rows and switches colour and input modes.

## Design

Designs and the spikes run for them. Read a design for its status, built or not, and a spike for its
runs and a recommendation.

- [Headless sessions a program can run](design/headless-sessions.md) — headless as a spawn mode of
  the fleet contract, a runner process on any target, typed turn ends with usage, and a GitHub App
  grant per imp session
- [A durable agent kind on imps](design/durable-agent-kind.md) — pi-durable as a headless harness on
  imp targets, with its store on the daemon's machine, and the transcript read from that store

- [Codex App Server queue spike](design/codex-app-server-bridge/spikes/server-queue/README.md) —
  whether the App Server's own queue can hold atc messages for Codex sessions, with the runs and a
  recommendation
- [Codex read-signal spike](design/codex-app-server-bridge/spikes/read-signal/README.md) — whether
  the Codex App Server bridge can tell that the model read a delivered message, with the runs and a
  recommendation

## Guides

- [Installing atc](guides/install.md) — Homebrew, the install script and the environment atc takes
- [Using atc](guides/using-atc.md) — spawning, the session list and its keys, Grok and Codex hooks,
  agents that drive agents, and restarting the daemon
- [Configuration](guides/configuration.md) — the `config.json` keys, with one guide per task:
  workspaces, targets and imps, principals, agents and gateways, brokered credentials, subscriptions
  on imps, and attention hooks
- [Events](guides/events.md) — daemon hooks, `atc events` and the events socket
- [Remote MCP](guides/remote-mcp.md) — serving a hosted assistant, adding and approving clients,
  grants, watching a terminal in a browser, and the systemd units
- [Backing up and restoring the daemon](guides/backup.md) — `atc backup` and putting a backup in
  place of the state database
- [Running atc-gateway](guides/gateway.md) — the daemon listener and its tokens, the registry,
  serving and clients

## Runbooks

- [Development](runbooks/development.md) — setting up a checkout, running from source in a home of
  its own, and the test scripts
- [Releasing](runbooks/releasing.md) — the release App, the Homebrew tap, the image pin, the first
  publish and recovering a release
