# headless-turns

A headless session runs its agent with no terminal, one turn per prompt. A script spawns it with a
first prompt, submits later turns, and reads each turn's end and the tokens it used. See
[Session turns](../../../../docs/architecture/sessions/turns.md) for the turn queue and the end
kinds.

## Sub-features

- Spawn: `session.spawn` with `mode: 'headless'` and a prompt starts turn 1 at once. The session
  reads `working`, then `done` when the turn ends with a result.
- A later turn: `atc_terminal_type` on a headless session submits its `text` as the next turn,
  answers with the turn's number, and resumes the same agent session with `--resume`.
- A queued turn: a turn submitted while one runs waits, and starts when the running turn's process
  exits.
- Turn ends: `result` with the result text, or `failed` with a reason: `agent_error`, `no_result` or
  `stopped`. To play each end, see "How to drive it".
- Usage: a `result` or `agent_error` end carries the turn's own tokens and cost, which the daemon
  works out from the agent session's running totals. A `no_result` end carries null usage.
- Stop: `stop-session` ends a running turn with the last end the daemon read from it, or `failed`
  with `stopped` before one, and the session stays listed as exited.
- A background wake: a process that writes a second result after its first keeps its turn `running`
  until it exits. The turn then ends with the last result, and its usage covers both.
- Eject and adopt: in the TUI's session list, `H` on a live terminal session asks for an
  instruction, and hands the session to a headless turn that runs it. `atc_session_eject` does the
  same with a `prompt`, and answers `{ ejected: true, turn }`, the handoff turn's number. `P` on the
  ejected session starts its terminal again with `--resume`.
- Can't be driven: a `process_lost` end, a `host_unavailable` end and a usage-limit end. The
  stand-in exits cleanly and reports no rate limit, and it runs on the local machine, which is never
  unavailable.

## How a user reaches it

- A script calls `session.spawn` with `mode: 'headless'` and a prompt, through `@atcx/client`.
  `atc_session_spawn` takes no mode.
- An agent calls `atc_terminal_type` to submit a turn, and `atc_session_get` or `atc_events_read` to
  read it. It calls `atc_session_eject` to hand a terminal session to a headless run.
- In the TUI, `ctrl+space` opens the session list, where `H` ejects and `P` adopts.

## How to drive it

Pick how the next headless turns end, then spawn one:

```wringer
bun verify action set-stand-in-turn --turn result
bun verify action spawn-headless-session --name wv-headless --prompt 'check the hangar'
bun verify db query "select session_id, number, state, turn_end from turns"
```

With the `spawn-headless-session` action's `data.id` as `session`, read the turn with
`bun verify mcp call atc_session_get --server atc --args '{"session":"<id>"}'`, which returns
`result` and `turn`. Call `atc_events_read` with the same `--args`, which returns a `turn.ended`
event per turn. Submit the next turn with `atc_terminal_type` and a `text`.

`set-stand-in-turn` takes `error`, `no-result` or `background` for the other ends. The daemon logs
nothing of a background wake, so read the turn's row while the process runs, where it reads
`running`, and again once it exits. For the eject, spawn a terminal session with `spawn-session`,
open the list in the TUI, send `H` with `terminal type`, type the instruction at
`eject: headless instruction`, and press `enter`.

To eject through MCP, spawn a terminal session with the `spawn-session` action, and wait until it
lists as `blocked`: the stand-in has reported its agent session id by then. Call
`bun verify mcp call atc_session_eject --server atc --args '{"session":"<id>","prompt":"check the hangar"}'`.
Make the same call with `--server gateway` on a second terminal session, under the id that
`atc_sessions_list --server gateway` gives it. Read the answer's `turn` with `atc_session_get` and
that `turn` until it reads `ended`.

## Gotchas

- A turn's row reads `running` for about 2 s, and a `background` turn's for about 8 s, until its
  process exits. A `no-result` turn ends at once.
- The end you pick with `set-stand-in-turn` holds for every later headless run of every session,
  until you set it back with `--turn result`.
- `atc events` prints no `turn.ended`; read turn ends with `atc_events_read` or the `turns` table.
- `atc_terminal_read` refuses a headless session with `session_dead`, since it has no screen.
- An eject's handoff turn starts only once the terminal's process has exited. The stand-in exits on
  the kill, so the turn starts about a second after `enter`, and a turn submitted during that wait
  can't be reached here.
- After an eject, the session list stays open: `ctrl+space` closes it, so send `P` straight away.
