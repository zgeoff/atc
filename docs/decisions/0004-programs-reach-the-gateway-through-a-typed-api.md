# 0004: Programs reach the gateway through a typed API

- Date: 2026-11-25
- Decided by: the owner
- Status: decided

## Decision

Programs call the gateway through a typed oRPC API. Models use the gateway's MCP tools. For both
interfaces, the same fleet router runs each operation and applies its permission rules.

## Why

- Use the published contract to catch calls with the wrong procedure or fields at build time.
- In a program, you can use service tokens, identify the host daemon from the session ID, and read
  one event stream across the fleet.
- The MCP tools could call the router through their shared caller interface and still shape replies
  for models.

## Rejected alternatives

| Option                                       | Why not                                                                                                                            |
| -------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| Use MCP alone.                               | Programs would unpack tool results and poll for events. They would discover version mismatches at runtime.                         |
| Connect directly to each daemon over TCP.    | Programs would manage access to each daemon and merge their events. They would lose gateway-issued session IDs and service tokens. |
| Give the typed API its own fleet operations. | Maintainers have to keep two sets of operation rules and permission checks in sync.                                                |
