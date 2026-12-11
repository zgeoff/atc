# 0002: Clients and daemons talk across minor versions

- Date: 2026-11-20
- Decided by: the owner
- Status: decided

## Decision

An atc client and daemon must be able to communicate when their major version numbers match. Within
a major version, make only additive changes to the protocol. Before a client sends a new input that
changes the behavior of a call, it checks that the daemon supports that input.

## Why

- People who use the terminal UI or run an MCP server against a remote daemon can upgrade each
  machine on its own schedule.
- Developers who build their own clients against the published contract can release them
  independently of atc.

## Rejected alternatives

| Option                                                                                                   | Why not                                                                                        |
| -------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| Require the same protocol number on both sides.                                                          | When the protocol number changes, people have to upgrade both sides before they can reconnect. |
| Let clients retry with the daemon's protocol number.                                                     | A client can connect and misread a reply that its version does not understand.                 |
| Match major versions for third-party clients and require the same protocol number for atc's own clients. | People using atc's own clients with remote daemons would still have to coordinate upgrades.    |
