# mcp-fleet-tools

An agent that runs `atc mcp` as an MCP server drives other agents with its tools: it spawns a
session, types into it, reads its screen, and stops it. `atc mcp` over stdio lists every tool and
leaves the access checks to the daemon. Run from a session whose environment sets `ATC_BRIDGE` and
`ATC_SOCKET`, it acts with that session's grant, and otherwise as the daemon's owner. See
[request authority](../../../../docs/architecture/access/request-authority.md#local-socket-and-caller-session).

## Sub-features

- Spawn: `atc_session_spawn` takes a folder, `cwd`, and a name, and returns the new session with its
  id and its state.
- List and get: `atc_sessions_list` gives every session, and `atc_session_get` one session by id,
  each with its state and whether it is alive.
- Read a given turn: `atc_session_get` with `turn` returns the turn with that number, with its state
  and end, and without `turn` it returns the latest turn. A number the session holds no turn for
  returns `turn` null. `result` stays the reply of the latest turn that ended with a reply, whatever
  `turn` you pass.
- Type: `atc_terminal_type` writes a line to the session's terminal. While the session waits on a
  permission prompt, it refuses with the code `permission_pending`, since typed text would pick a
  menu option.
- Read: `atc_terminal_read` gives the text on the session's screen.
- Stop and forget: `atc_session_stop` stops the agent, and the session stays listed as exited.
  `atc_session_forget` removes it, and refuses a pinned session with `session_pinned`.
- Choose: `atc_terminal_choose` answers a permission menu. Can't be driven: the stand-in reports a
  permission prompt through a hook but draws no menu on its screen, so there is nothing to pick.
- Rename and pin: `atc_session_update` sets a session's name or pin.
- Transcript: `atc_transcript_read` gives the rows of the agent's transcript, which the stand-in
  leaves empty.
- Export: `atc_session_export` gives the session's log. Can't be driven: a stand-in session has no
  log, and the tool refuses with `unsupported_operation`.
- Adopt: `atc_session_adopt` starts a terminal for a session `atc_session_stop` stopped, and the
  stand-in comes back with `--resume` and its agent session id. A second adopt is refused with
  `no_such_session` while the terminal runs.
- Eject: `atc_session_eject` hands a live terminal session to a headless run. The
  [headless-turns](./feature-headless-turns.md) map drives it.
- Rebind: `atc_session_auth_rebind`. Can't be driven: the tool refuses with `unsupported_operation`,
  because the stand-in claude takes no credential from the target's broker.

## How a user reaches it

- An agent with `atc mcp` registered as an MCP server, such as through
  `claude mcp add atc -- atc mcp`.

## How to drive it

Read the run's home with `bun verify status --get endpoints.home`. Spawn a session there with
`bun verify mcp call atc_session_spawn --server atc --args '{"cwd":"<home>","name":"wv-mcp"}'`, and
note `structuredContent.id`. With that id as `session`, call `atc_terminal_type` with a `text`, then
`atc_terminal_read`, then `atc_session_stop`, then list:

```wringer
bun verify mcp call atc_sessions_list --server atc
```

Then call `atc_session_adopt` with the same id, and read the screen with `atc_terminal_read` for the
stand-in's `--resume` line.

To see a typed line reach the agent, run `bun verify action set-stand-in-start --start turn-done`
before the spawn: the session then waits at `done`, and the screen shows `GOT:` and the line. Once
the screen shows `GOT:`, set it back with `--start permission`: the stand-in reads its start as it
boots, after the spawn has answered.

To read a given turn, run `bun verify action set-stand-in-turn --turn result`, so each turn ends
with a reply, then spawn a headless session with
`bun verify action spawn-headless-session --name wv-turns --prompt 'check the hangar'`. An action
returns the session id in `data.id`, where an MCP spawn returns it in `structuredContent.id`. Call
`atc_session_get` with that id and `turn: 1` until turn 1 reads `ended`, about 2 s. On a headless
session, `atc_terminal_type` submits its `text` as the next turn and answers with the turn's number,
as [headless-turns](feature-headless-turns.md) says. Call it once to make turn 2. Then call
`atc_session_get` with `turn: 1`, and check that it returns turn 1 ended with `GOT:check the hangar`
in `turn.end.result`. Call it without `turn`, and check that it returns turn 2. Call it with
`turn: 99`, and check that it returns `turn` null. When `atc_terminal_type` succeeds and answers
with no `turn`, the session holds only turn 1: drive `turn: 1` and `turn: 99`, and say so in `done`.

## Gotchas

- A spawn returns `working` at once; the stand-in reports its prompt or its turn's end a moment
  later.
