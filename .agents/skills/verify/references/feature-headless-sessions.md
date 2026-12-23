# headless-sessions

A person ejects a terminal session from the session list, and atc runs it headless: one agent
process per turn, with no terminal. A script or an agent then reads the session's mode, state,
`alive` and lifecycle. See [Session turns](../../../../docs/architecture/sessions/turns.md) for what
each lifecycle field reads during and between turns. For turn ends, usage and later turns, see
[headless-turns](feature-headless-turns.md).

## Sub-features

- Eject: `H` on a live terminal session in the session list opens the `eject: headless instruction`
  box. Enter hands the session to a headless turn that runs the typed instruction, or a default
  instruction when the box is empty. `H` does nothing on a session that can't eject.
- The handoff turn: the session reads `working` while the turn runs, then `done` when it ends with a
  result. The row's last status shows the turn's result.
- Readings during a turn: `mode` `headless`, `alive` true, `lifecycle.harness` `running`.
- Readings between turns: `alive` false and `lifecycle.harness` `exited`, while `state` stays what
  the last turn left. The list keeps the row open, with `P reattach`, and the session takes the next
  turn.
- Kill: `K`, then `y`, makes the state `exited`, `lifecycle.desired` `stop`, and the row `○`.
- `lifecycle.vm`: reads `none` on `local`, whose sessions run on no host that sleeps.
- A sleeping host: `lifecycle.vm` `asleep` between turns, `awake` during one, and `unknown` when a
  host read fails. Can't be driven: these need an imp target, and `local` has none.
- A turn submitted while the eject waits for the terminal's exit queues behind the handoff turn.
  Can't be driven: the stand-in exits about a second after the kill, too soon to submit one.
- A lost process: `lifecycle.endConfirmed` false after a turn. Can't be driven: the stand-in exits
  cleanly, so the daemon always sees its exit.

## How a user reaches it

- `ctrl+space` opens the session list, where `H` ejects and Enter in the box confirms. On `local`
  this is the only way a user gets a headless session, because `atc_session_spawn` takes no mode.
- An agent reads the session with `atc_sessions_list` and `atc_session_get`, and a script follows
  its `SessionState` events with `atc events`.

## How to drive it

Spawn a terminal session, then open the list:

```wringer
bun verify terminal start atc
bun verify terminal wait --text 'n  new'
bun verify action spawn-session --name wv-headless-eject
bun verify terminal press ctrl+space
bun verify terminal wait --text 'needs you: needs permission'
```

Send `H` with `terminal type --text H`, wait for `eject: headless instruction`, and press `enter`.
With the spawn's `data.id` as `session`, read the session before and after the eject with
`bun verify mcp call atc_session_get --server atc --args '{"session":"<id>"}'`, whose `session`
holds `mode`, `state`, `alive` and `lifecycle`, and whose `turn` holds the handoff turn's end.
`atc_sessions_list` lists the same fields per session. Read the session's `SessionState` events:

```wringer
bun verify session-events --name wv-headless-eject
```

To read the session during a turn, submit one with `atc_terminal_type` and a `text`, and read the
list straight away. Then kill it from the list with `terminal type --text K` and `terminal press y`.

## Gotchas

- The handoff turn starts only once the terminal's process has exited. The stand-in exits on the
  kill, so the turn starts about a second after Enter, then runs about 2 s.
- A headless row shows `alive` false between turns and still takes prompts. Ask whether the session
  is open by its `state`, which reads `exited` only after a kill.
- `session-events` lists each event's `state` only. Read `alive` and `lifecycle` with the MCP tools.
