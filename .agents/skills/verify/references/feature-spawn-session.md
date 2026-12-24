# spawn-session

A person at the TUI, atc's terminal client, presses `n` on home to spawn a session: they pick a
workspace, give the session a name and, if they like, a first prompt. The session then takes the
whole screen, and they work in it as in a plain terminal. Going home leaves it running in the
daemon.

## Sub-features

- Home: the `atc` wordmark, a line that counts the sessions and the ones that need you, and the
  keys, with `n  new` among them.
- Spawn picker: the steps `spawn: workspace`, `spawn: name` and `spawn: initial prompt`. With one
  agent installed, the picker skips the agent step. Under the default `vim` keymap, the first Esc in
  a field enters normal mode and a second goes back a step; under the `standard` keymap, one Esc
  goes back.
- Agent step: `spawn: agent` lists each agent by its label, with its config id dimmed beside it when
  the two differ in more than letter case. Typed text filters the rows by label and by id, and Enter
  takes the highlighted row. With no row left, Enter does nothing. While the list loads, you can
  type: once the list arrives, the text filters it, and Enter does nothing until then. When the
  daemon can start only one agent, the picker skips the step, and the text goes to the workspace
  list.
- Workspace list: the TUI's own folder first, shown as `~`, then folders the daemon's sources offer.
  Typed text filters the list, and a typed path lists the folders it completes to. `Tab` on a row
  fills its path into the input, such as `~/`. `Shift+Tab` changes nothing. In insert mode `Ctrl-U`
  clears the input, and in normal mode it moves the selection up half a window. `Enter` on typed
  text that isn't a path goes to the Git sources first. After you move the highlight, `Enter` takes
  that row instead, until you change the text or a refresh removes the row.
- Vim keys: in normal mode the hint starts with `NORMAL ·`. Motions, operators, `.` and `u` edit the
  field's text, and on the workspace list `j`, `k`, `gg` and `G` move the selection.
- Caret: in the workspace and name fields, the left and right arrows move the caret, so typed text
  lands where it sits.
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

Start the TUI, open the picker, fill the workspace with `Tab`, then clear it:

```wringer
bun verify terminal start atc
bun verify terminal wait --text 'n  new'
bun verify terminal press n
bun verify terminal wait --text 'spawn: workspace'
bun verify terminal press tab
bun verify terminal wait --text '> ~/'
bun verify terminal press ctrl+u
```

Press Enter to pick `~`, then type a name, move the caret back two places and type inside it:

```wringer
bun verify terminal press enter
bun verify terminal wait --text 'spawn: name'
bun verify terminal type --text wv-spawn
bun verify terminal press left left
bun verify terminal type --text X
bun verify terminal wait --text '> wv-spaXwn'
```

Clear the name with `ctrl+u`, type `wv-spawn`, and press Enter. At `spawn: initial prompt`, type a
prompt with `terminal type`, press Enter, and wait for `FAKE_CLAUDE_UP`: the stand-in's line, which
ends with the prompt. Type a line and press Enter, and wait for `GOT:` and the line. Go home with
`ctrl+space`, then `i`. Read the session's stored row before and after:

```wringer
bun verify db query "select name, agent, exited from fleet where name = 'wv-spawn'"
```

Edit the name in normal mode. After the name step opens, type `wv foo bar`, press Esc, and wait for
`NORMAL ·`. Type `0dw` and expect `> foo bar`, type `u` to get the name back, and type `wciwQQ` to
get `wv QQ bar`. `c` leaves the field in insert mode, so press Esc twice more to go back to the
workspace list. To read the list's selection, type `/tmp/` plus a folder you made, press Esc, type
`jj`, and press Enter. Read the folder the selection was on in the name step's hint. `G` selects the
last row and `gg` the first.

To drive the `standard` keymap, add `"keymap": "standard"` to the file that
`bun verify status --get endpoints.config` prints, then start a new terminal, since the TUI reads
the keymap as it starts. In the name step, expect `j` and `k` to type letters, no `NORMAL` in the
hint, and one Esc to go back. Take `keymap` out of the file again when you are done, so the next
feature runs under the default.

To drive the agent step, add a second agent to the run. Read the stand-in's path with
`bun verify status --get endpoints.stub`, and add
`"work-lab": { "kind": "claude", "label": "Work Lab", "mark": "w", "bin": "<the stub path>" }` to
`agents` in the file that `bun verify status --get endpoints.config` prints. The daemon reads the
entry on a reload, so send SIGHUP to this run's daemon. Read its pid from `atc-daemon.pid` in the
`runtime` folder under `bun verify status --get endpoints.root`, and check that the run's home is in
the process's environment before you signal it, because another atc daemon on the machine can hold
live sessions.

Then start a new terminal, press `n`, type `lab` at `spawn: agent`, and expect one row. Press Enter
through the steps, and read the `agent` column of the session's row. Take the entry out of the file
and reload again when you are done, so the next feature runs with one agent.

## Gotchas

- The stand-in repaints its `FAKE_CLAUDE_UP` line each time the terminal resizes, so the line can
  show twice.
