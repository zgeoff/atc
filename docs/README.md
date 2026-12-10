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

How atc is built: the parts, what each one owns, and what holds whatever a caller does.

- [Architecture overview](architecture/overview.md) — the path of a keystroke, the topology, the
  data and the cross-cutting rules, on one page

### Daemon

- [The daemon](architecture/daemon/daemon.md) — one daemon per state directory, startup, who boots
  it, protocol mismatches, the listeners and stopping
- [Restarting the daemon](architecture/daemon/restart.md) — the restart worker, the unit path and
  the plain path, verifying the fleet, and one restart at a time
- [Sessions](architecture/daemon/sessions.md) — state from hooks and status reports, names, the
  lifecycle layers, sub-sessions, ending a session and the headless handoff
- [Fleet and restore](architecture/daemon/fleet-and-restore.md) — the state store, the fleet rows,
  the staggered restore and what each failure costs
- [Terminals](architecture/daemon/terminals.md) — the screen model, attaching, backpressure, several
  clients on one session and submitting a line

### TUI

- [The TUI and its daemons](architecture/tui/daemon-links.md) — one link per daemon, the primary
  daemon, link states and retries, session keys, and confirmations that hold their key
- [The compositor](architecture/tui/compositor.md) — the session emulator, layers and frames,
  colour, mirrored input modes, status reports and the last row
- [Home](architecture/tui/home.md) — the screen with no session attached: the wordmark, the fleet
  line, the keys, and where the notices of the old status bar went
- [The session list](architecture/tui/session-list.md) — the panel over home or the attached
  session, grouping, jump mode, ending a session, and how the attachment outlives the list
- [The fleet bar](architecture/tui/fleet-bar.md) — the bar on the last row while attached, places
  and their labels and colours, layout levels, and Claude Code's status line

### Protocol

- [The client protocol](architecture/protocol/protocol.md) — JSON lines, errors, the handshake,
  versions, events and the connection lifecycle
- [Principals](architecture/protocol/principals.md) — acting as a principal, reach, and the TCP
  listener with its bearer tokens
- [Idempotent requests](architecture/protocol/idempotency.md) — keys, unknown outcomes, recovery
  after a crash and replay-only resends
- [Messages](architecture/protocol/messages.md) — the inbox, the tap, answers by turn, notes, and
  remote sessions' outboxes
- [Events](architecture/protocol/events.md) — the consumers, the event trail and its cursors, the
  events socket and user hooks
- [The published contract](architecture/protocol/contract.md) — what `@atcx/contract` holds, its
  light entry, checking a daemon, and its version
- [The published client](architecture/protocol/client.md) — what `@atcx/client` holds, how a
  connection behaves, its errors, and how atc uses and publishes it

### Agents

- [Adapters](architecture/agents/adapters.md) — the adapter interface, the registry, gateway agents,
  the agent picker and spawn options
- [Agent integration](architecture/agents/agent-integration.md) — session helpers, Claude Code's
  settings and statusline, the atc-bridge mod, and Grok and Codex hooks
- [The pi agent](architecture/agents/pi.md) — the pi host each turn runs, its tools and usage, and
  the daemon's store for each `pi` session with its turn tokens

### Execution

- [Execution targets](architecture/execution/targets.md) — providers and capabilities, binding to a
  target, the one check and the environment a harness gets
- [The imp provider](architecture/execution/imp-provider.md) — leases, the guest folder, the session
  bridge and reconnecting to a harness
- [The docker provider](architecture/execution/docker-provider.md) — the objects on the Engine, the
  lifecycle, the token launch and the refusals
- [The sprites provider](architecture/execution/sprites-provider.md) — the sprite and its execs, the
  relay, the connector routes and the refusals
- [Runtime auth](architecture/execution/runtime-auth.md) — broker bindings, spawn checks, admission,
  revoke and rebind
- [Workspaces](architecture/execution/workspaces.md) — sources, the materialization phases, claims
  and rollback, and the spawn picker's sources
- [Workspace cleanup](architecture/execution/workspace-cleanup.md) — the checks and removal of a
  forget, and `atc workspaces prune`
- [Session record](architecture/execution/session-record.md) — the record's format, declaring record
  scope, delivery and who may change it

### Remote access

- [The MCP servers](architecture/remote/mcp.md) — tools and grant scopes, the stdio server, remote
  callers, reconnecting and reading notes
- [MCP Events](architecture/remote/mcp-events.md) — the two protocol revisions, the event types,
  subscribing a webhook, delivery from the trail, and what a subscriber does
- [OAuth](architecture/remote/oauth.md) — the authorization server, connecting a client, grants and
  tokens, and the request checks
- [Live terminals](architecture/remote/live-terminal.md) — the WebSocket that streams a session's
  terminal to a browser, its tokens and checks, the frames, and slow viewers
- [The gateway](architecture/remote/gateway.md) — the gateway binary, ids and routing across
  daemons, and lost answers
- [The typed fleet API](architecture/remote/fleet-api.md) — the fleet router behind `/mcp` and
  `/rpc`, its two contracts and scopes, the `/rpc` route and the event stream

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
