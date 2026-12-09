# spawn-session

A person at the TUI, atc's terminal client, presses `n` on home to spawn a session: they pick a
workspace, give the session a name and, if they like, a first prompt. The session then takes the
whole screen, and they work in it as in a plain terminal. Going home leaves it running in the
daemon.

## Sub-features

- Home: the `atc` wordmark, a line that counts the sessions and the ones that need you, and the
  keys, with `n  new` among them.
- Spawn picker: the steps `spawn: workspace`, `spawn: name` and `spawn: initial prompt`. With one
  agent installed, the picker skips the agent step. Esc goes back a step.
- Workspace list: the TUI's own folder first, shown as `~`, then folders the daemon's sources offer.
  Typed text filters the list, and a typed path lists the folders it completes to.
- First prompt: the text reaches the agent as its last argument. Enter on an empty prompt starts the
  agent with none.
- Attached session: the agent's screen fills the terminal, with the fleet bar on the last row. Typed
  text reaches the agent.
- Repository rows and the target and ref steps. Can't be driven: the run's config offers no
  repository source.

## How a user reaches it

- `n` on home, or `n` in the session list that `ctrl+space` opens.
- From an attached session, `ctrl+space` then `i` goes home, and the session keeps running.

## How to drive it

Start the TUI and open the picker:

```wringer
bun verify terminal start atc
bun verify terminal wait --text 'n  new'
bun verify terminal press n
bun verify terminal wait --text 'spawn: workspace'
```

Press Enter to pick `~`, wait for `spawn: name`, type a `wv-` name, and press Enter. At
`spawn: initial prompt`, type a prompt with `terminal type`, press Enter, and wait for
`FAKE_CLAUDE_UP`: the stand-in's line, which ends with the prompt. Type a line and press Enter, and
wait for `GOT:` and the line. Go home with `ctrl+space`, then `i`. Read the session's stored row
before and after:

```wringer
bun verify db query "select name, agent, exited from fleet where name = 'wv-spawn'"
```

## Gotchas

- The stand-in repaints its `FAKE_CLAUDE_UP` line each time the terminal resizes, so the line can
  show twice.
