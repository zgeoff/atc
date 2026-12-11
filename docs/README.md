# atc documentation

## Architecture

- Trace a request across processes and find where atc keeps state in the [overview](architecture/overview.md).

### Access

- Trace caller identity and target grants in [request authority](architecture/access/request-authority.md).
- Follow guest credentials from setup through revocation in [runtime credentials](architecture/access/runtime-credentials.md).
- Check which repositories an imp can access through [GitHub App grants](architecture/access/runtime-credentials.md#scoped-github-app-grants).

### Execution

- Check which settings need a restart in [daemon config reload](architecture/execution/config-reload.md).
- [How atc selects a target and keeps the session on it](architecture/execution/targets.md).
- Follow checkout, verification and cleanup in [workspaces](architecture/execution/workspaces.md).

### Requests

- [How clients and servers handle different API versions](architecture/requests/api-compatibility.md).
- [How the TUI and gateway find a session's daemon](architecture/requests/daemon-routing.md).
- Follow saved events through reads, streams and webhooks in [event delivery](architecture/requests/event-delivery.md).
- [How clients recover a result from the same daemon when they retry a request](architecture/requests/idempotency.md).

### Sessions

- Trace agent launches, hook reports, status and session names in [agent integration](architecture/sessions/agent-integration.md).
- Follow a message from the inbox through acknowledgement and completion in [message delivery](architecture/sessions/message-delivery.md).
- [How the daemon saves and restores the fleet](architecture/sessions/recovery.md).
- [How the daemon sets a shared terminal size and clients recover missed output](architecture/sessions/terminal-attachment.md).
- [Where the daemon gets transcript logs and how it serves pages and exports](architecture/sessions/transcripts.md).
- [How the daemon runs terminal and headless turns and switches between modes](architecture/sessions/turns.md).

### TUI

- [How the TUI compositor layers views and updates frames, the cursor and input modes](architecture/tui/compositor.md).

## Decisions

- [Why atc brokers credentials for Sprites sessions through connectors](decisions/0001-sprites-credentials-through-connectors.md).
- [Why clients and daemons can upgrade separately across minor versions](decisions/0002-clients-and-daemons-talk-across-minor-versions.md).
- [Why the TUI draws attached terminals in its own view](decisions/0003-the-tui-composites-attached-sessions.md).
- [Why programs use a typed API to reach the gateway](decisions/0004-programs-reach-the-gateway-through-a-typed-api.md).

## Guides

- [Back up daemon state and restore it](guides/backup.md).
- [Set up daemon hooks](guides/events.md) or read session events from a shell or socket.
- [Deploy atc-gateway](guides/gateway.md) to connect daemons and grant clients access.
- [Watch a session in a browser](guides/live-terminal.html).
- [Start a remote MCP server](guides/remote-mcp.md), connect clients and grant access to targets.
- [Use the atc TypeScript packages](guides/typescript.md).
- [Start and manage sessions](guides/using-atc.md), set up agent hooks and restart the daemon.

### Configuration

- [Configure atc](guides/configuration.md).
- [Add an agent profile or configure a Claude-compatible backend](guides/configuration/agents.md).
- [Connect secrets to agents](guides/configuration/brokered-credentials.md) and give guest sessions GitHub access.
- [Run a Claude gateway with brokered credentials](guides/configuration/brokered-gateways.md).
- [Sign in to Claude on an imp](guides/configuration/claude-subscription.md) and add tools to the session.
- [Sign in to Codex on an imp](guides/configuration/codex-subscription.md) and reuse the sign-in for Codex tools in Claude.
- [Prepare a Docker image and run Claude in a container](guides/configuration/docker-targets.md).
- [Run Claude on a Sprite](guides/configuration/sprites-targets.md) and remove the Sprite's access when you finish.
- [Add an imp target](guides/configuration/targets.md) and set clone trust, a clone mirror or session variables.
- [Choose repositories and checkout locations](guides/configuration/workspaces.md) and clean up leftover folders.

## Runbooks

- [Set up a checkout](runbooks/development.md), run from source in a separate home and test a change.
- [Set up release access](runbooks/releasing.md), cut a release or recover one that failed.
