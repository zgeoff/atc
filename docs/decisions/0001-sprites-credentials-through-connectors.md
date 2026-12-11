# 0001: Sprites connectors keep API credentials outside sprites

- Date: 2026-11-19
- Decided by: the owner
- Status: decided

## Decision

Claude sessions that atc runs on Sprites never hold API credentials. The owner stores the session's
API credentials in Sprites connectors. When Claude sends an API request through a connector, Sprites
adds the credential outside the sprite.

See
[how atc delivers credentials to a session's host](../architecture/access/runtime-credentials.md).

## Why

- If you pass a credential to Claude, a process in the sprite could read it. Credentials on the
  sprite's disk survive sleep.
- Claude Code 2.1.319 streamed replies through a Sprites connector in a manual check on 2026-11-19.
  Sprites returned HTTP 403 when a sprite tried to use a connector whose policy denied access to
  that sprite.

## Rejected alternatives

| Option                                                                 | Why not                                                                                                         |
| ---------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| Pass the API credential when atc starts Claude                         | Processes in the sprite could read the credential while Claude runs.                                            |
| Sign in inside the sprite                                              | You would leave credentials on the sprite's persistent disk.                                                    |
| Proxy API requests through the atc daemon                              | Every reply would stream through the daemon, and a daemon restart would interrupt requests.                     |
| Use atc's credential broker to grant and revoke access for each sprite | Sprites grants access by sprite name prefix. The broker must be able to revoke access for one sprite at a time. |
