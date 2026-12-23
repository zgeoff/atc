# 0002: Clients and daemons talk while their contract majors match

- Date: 2026-11-20
- Updated: 2026-12-24
- Decided by: the owner
- Status: decided

## Decision

Give the protocol a compatibility number of its own, the contract major, separate from the atc
version. Keep atc clients and daemons compatible whenever their contract majors match, and raise the
number only when the protocol breaks. Within a contract major, make only additive changes to the
protocol. Before a client sends a new input that changes the behavior of a call, it checks that the
daemon supports that input.

See [API compatibility](../architecture/requests/api-compatibility.md) for the handshake and support
checks.

## Why

- If you use the terminal UI or run an MCP server against a remote daemon, you can upgrade each
  machine on its own schedule.
- If you build your own clients against the published contract, you can release them independently
  of atc.
- You can mix builds with additive changes because daemons ignore unknown input fields and clients
  ignore unknown reply fields.
- A breaking change to anything else, such as a config key, cuts no client off.

## Rejected alternatives

| Option                                                                                                   | Why not                                                                                                                                                    |
| -------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Match the major version of atc itself.                                                                   | Every breaking release cut off older clients. The one breaking change in 8.0.0 was a config rule, and it refused every client on version 7 (seen 2026-12). |
| Require the same protocol number on both sides.                                                          | When the protocol number changes, people have to upgrade both sides before they can reconnect.                                                             |
| Let clients retry with the daemon's protocol number.                                                     | A client can connect and misread a reply that its version does not understand.                                                                             |
| Match major versions for third-party clients and require the same protocol number for atc's own clients. | People using atc's own clients with remote daemons would still have to coordinate upgrades.                                                                |
