# 0001: Sprites connectors keep API credentials outside sprites

- Date: 2026-11-19
- Decided by: the owner
- Status: decided

## Decision

Claude sessions that atc runs on Sprites never hold API credentials. The user stores the session's
API credentials in Sprites connectors. When Claude sends an API request through a connector, Sprites
adds the credential outside the sprite.

See
[how atc delivers credentials to a session's host](../architecture/access/runtime-credentials.md).

## Why

- atc keeps the daemon's environment off every remote host.
- If you pass a credential to Claude, a process in the sprite could read it. Credentials on the
  sprite's disk survive sleep.
- Claude Code 2.1.319 streamed replies through a Sprites connector in a manual check on 2026-11-19.
  Sprites returned HTTP 403 when a sprite tried to use a connector whose policy denied access to
  that sprite.

## Rejected alternatives

| Option                                                                 | Why not                                                                                                                                             |
| ---------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| Pass the API credential when atc starts Claude                         | Processes in the sprite could read the credential while Claude runs.                                                                                |
| Sign in inside the sprite                                              | You would sign in again for each session's fresh sprite and leave credentials on its disk.                                                          |
| Proxy API requests through the atc daemon                              | Every reply would stream through the daemon, and a daemon restart would interrupt requests.                                                         |
| Use atc's credential broker to grant and revoke access for each sprite | In November 2026, Sprites granted access by name prefix. The broker would wait indefinitely because Sprites could not revoke access for one sprite. |
