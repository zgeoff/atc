# Features

## Terminal client

- [spawn-session](feature-spawn-session.md): Spawn a session from the TUI picker with a name and a
  first prompt, work in it, and go home
- [session-list](feature-session-list.md): Open the session list with the leader key, read its state
  marks, group, filter, jump, pin and attach
- [kill-and-end](feature-kill-and-end.md): Kill a session from the session list, revive it, and end
  it

## Scripts

- [events-stream](feature-events-stream.md): Follow the fleet with `atc events` while a session
  starts, changes and stops
- [headless-turns](feature-headless-turns.md): Spawn a headless session, submit turns to it, and
  read each turn's end and usage, a second result after a background wake included
- [headless-sessions](feature-headless-sessions.md): Eject a session from the session list to run
  headless, run a turn to its end, and read its mode, state, `alive` and lifecycle
- [cli-send](feature-cli-send.md): Send a session a message with `atc send`, then read and wait on
  it with `atc message get`
- [state-backup](feature-state-backup.md): Write a copy of the running daemon's state database with
  `atc backup`

## Agent tools

- [mcp-fleet-tools](feature-mcp-fleet-tools.md): Spawn, type into, read and stop a session with the
  tools of `atc mcp`
- [session-messages](feature-session-messages.md): Send a session a message with `atc mcp`, see it
  reach the session, and read it

## Remote access

- [remote-mcp-http](feature-remote-mcp-http.md): Sign in to `atc mcp --http` as a service client,
  call the fleet tools, and list its clients and grants
- [gateway-routing](feature-gateway-routing.md): Call a tool through atc-gateway, see the daemon
  refuse a gateway with a wrong token, and read the deployed gateway

## Execution targets

- [docker-target](feature-docker-target.md): Run a session in docker containers, wake it after a
  kill, and forget it
