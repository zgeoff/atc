# headless-sessions

You eject a terminal session from the session list, and atc runs its agent headless, one turn at a
time with no terminal. A script or an agent then reads the session's mode, state, `alive` and
lifecycle. See [Session turns](../../../../docs/architecture/sessions/turns.md) for how `alive`, the
harness and the host change during and between turns. For turn ends, usage and later turns, see
[headless-turns](feature-headless-turns.md).

## Sub-features

- Eject: press `H` on a live terminal session in the session list, and the
  `eject: headless instruction` box opens. Press Enter, and the session's next turn runs headless
  with the typed instruction, or with a default one when the box is empty. Esc goes back to the
  list, and under the default `vim` keymap it takes two presses: the first leaves insert mode. `H`
  does nothing on a session whose agent has no headless mode, and the daemon refuses an eject when
  it can't resume the conversation.
- The handoff turn: it starts once the terminal's process has exited. The row's status shows the
  turn's end, and `atc_session_get` holds its result.
- Mode and state: `mode` changes from the terminal mode to `headless`. `state` follows each turn,
  and stays what the last turn left until the next one starts.
- `alive` and `lifecycle.harness`: they show an agent process running only while a turn runs.
  Between turns they show none, and the session still takes the next turn, so the list keeps the row
  open.
- `lifecycle.endConfirmed`: it shows whether the daemon saw the last turn's process exit.
- Kill: press `K`, then `y`. The session's `state` and `lifecycle.desired` show it stopped, and the
  row's mark changes.
- `lifecycle.vm` on `local`: it shows no host, because `local` runs sessions on no host that sleeps.
- A sleeping host: on an imp target, an idle host can sleep, and `lifecycle.vm` then reads `asleep`.
  Can't be driven: it needs an imp target, and `local` has none.
- A submit during the exit wait: if you submit a turn while the eject waits for the terminal's exit,
  the turn queues behind the handoff turn. Can't be driven: the stand-in exits as soon as the daemon
  kills it, so you can't hold the old terminal open.
- A lost process: `lifecycle.endConfirmed` false after a turn. Can't be driven: the local provider
  always sees its process exit.

## How a user reaches it

- In the TUI, `ctrl+space` opens the session list, where `H` ejects and Enter in the box confirms.
  `atc_session_spawn` takes no mode, so on `local` a person gets a headless session only by eject. A
  script can spawn one directly, as [headless-turns](feature-headless-turns.md) says.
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

With the `spawn-session` action's `data.id` as `session`, read the terminal session with
`bun verify mcp call atc_session_get --server atc --args '{"session":"<id>"}'`. Its `session` holds
`mode`, `state`, `alive` and `lifecycle`, and `atc_sessions_list` lists the same fields per session.

Select the `wv-headless-eject` row, send `H` with `terminal type --text H`, wait for
`eject: headless instruction`, and press `enter` with the box empty. Wait for the handoff turn's
result in the row, then read the session again with `atc_session_get`, whose `turn` now holds the
handoff turn's end:

```wringer
bun verify terminal wait --text 'GOT:Continue the task'
```

To read the session during a turn, submit one with `atc_terminal_type` and a `text`, and call
`atc_sessions_list` at once. Then kill the session from the list with `terminal type --text K` and
`terminal press y`, and read it again. Last, read the session's events, which now run from its spawn
to its kill:

```wringer
bun verify session-events --name wv-headless-eject
```

## Gotchas

- Between turns, `alive` reads false, and you can still submit the next turn. Read `state` to tell
  whether the session is open: after a kill, it reads `exited`.
- In the session list, a headless row between turns offers `K kill` and `P reattach`, because the
  TUI marks a session live while it takes prompts.
- `session-events` lists each event's kind and `state` only. Read `alive` and `lifecycle` with the
  MCP tools.
