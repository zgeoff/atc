# 0004: Programs reach the gateway through a typed API

- Date: 2026-11-25
- Decided by: the owner
- Status: decided

## Decision

Programs call the gateway through a typed oRPC API. Models use the gateway's MCP tools. The same
fleet router runs operations and applies their permission rules for both interfaces.

## Why

- Developers can use the published contract to catch calls with the wrong procedure or fields at
  build time.
- Programs can use service tokens, tell which daemon hosts a session from its ID, and read one event
  stream across the fleet.

## Rejected alternatives

| Option                                       | Why not                                                                             |
| -------------------------------------------- | ----------------------------------------------------------------------------------- |
| Use MCP alone.                               | Programs have to unpack tool results shaped for models.                             |
| Connect directly to each daemon over TCP.    | Programs have to manage access to each daemon and combine events themselves.        |
| Give the typed API its own fleet operations. | Maintainers have to keep two sets of operation rules and permission checks in sync. |
