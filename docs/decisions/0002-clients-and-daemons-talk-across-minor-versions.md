# 0002: Clients and daemons talk across minor versions

- Date: 2026-11-20
- Decided by: the owner
- Status: decided

## Decision

Keep atc clients and daemons compatible whenever their major version numbers match. Within a major
version, make only additive changes to the protocol. Before a client sends a new input that changes
the behavior of a call, it checks that the daemon supports that input.

See [API compatibility](../architecture/requests/api-compatibility.md) for the handshake and support
checks.

## Why

- If you use the terminal UI or run an MCP server against a remote daemon, you can upgrade each
  machine on its own schedule.
- If you build your own clients against the published contract, you can release them independently
  of atc.
- You can mix builds with additive changes because daemons ignore unknown input fields and clients
  ignore unknown reply fields.

## Rejected alternatives

| Option                                                                                                   | Why not                                                                                        |
| -------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| Require the same protocol number on both sides.                                                          | When the protocol number changes, people have to upgrade both sides before they can reconnect. |
| Let clients retry with the daemon's protocol number.                                                     | A client can connect and misread a reply that its version does not understand.                 |
| Match major versions for third-party clients and require the same protocol number for atc's own clients. | People using atc's own clients with remote daemons would still have to coordinate upgrades.    |
