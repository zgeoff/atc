# events-stream

A script runs `atc events` to follow the fleet: it prints one JSON object per line for each change,
such as a session that starts, changes state or exits, until the script stops it.

## Sub-features

- Session added: a `SessionAdded` line when a session starts, with the session's id, name and state.
- State change: a `SessionState` line each time a session's state changes, such as `working`,
  `blocked` or `done`.
- Exit: a `SessionState` line with the state `exited` when the agent stops.
- Removal: a `SessionRemoved` line when the session is forgotten or ended.
- Readable lines: `atc events --pretty` prints one readable line per event in place of JSON. Can't
  be driven: `cli run` waits for atc to exit, and `atc events` runs until it is stopped.

## How a user reaches it

- `atc events` in a shell, or `atc events --pretty`.

## How to drive it

`up` runs `atc events` for the whole run, as the `events` stream, and
`bun verify use --feature events-stream` marks where your feature's lines begin. Run it first. Start
and stop a session, then read its events:

```wringer
bun verify action spawn-session --name wv-events
bun verify action stop-session --name wv-events
bun verify session-events --name wv-events
bun verify stream read events
```

`session-events` lists the `ev` and `state` of each line about the session, in order.
`stream read events` gives every line since the mark, the whole JSON of each.

## Gotchas

- `session-events` waits up to 5 seconds for the exit line, then returns what it read.
- `stop-session` stops the agent; the session stays listed as exited until you forget it.
