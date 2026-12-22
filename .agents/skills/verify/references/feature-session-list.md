# session-list

The leader key, `ctrl+space`, opens the session list as a panel over home or over the attached
session. A person reads each session's state there, finds a session, and attaches it.

## Sub-features

- Panel: a top border that counts the sessions, with `◆ N need you` while any wait, and one row per
  session. A row shows a state mark, the name, the place, the agent and the last status.
- State marks: `◆` needs you, a spinner while running, `✓` turn done, `○` exited. Sessions that need
  you sort first, then the newest.
- Grouping: `g` cycles flat, by repository and by place, and the top border names the grouping.
- Filter: `/` opens a filter line, and the list keeps the rows whose name or folder holds the typed
  text. Esc clears it.
- Jump: `f`, then a letter of a name. One match attaches at once. With several, the letter after
  each match turns into its own label, such as `wv-last-a` and `wv-lsst-b` after `l`, and pressing a
  label attaches its row. A letter that is no label shows `no match`.
- Vim keys: under the default `vim` keymap, `G` selects the last row, and `Ctrl-D` and `Ctrl-U` move
  the selection by half the session rows the list shows. The list has no `gg`, because `g` cycles
  the grouping. The `standard` keymap has none of the three.
- Pin: `p` pins or unpins the selected row, and a pinned row stays on top.
- Attach and leave: Enter attaches the selected row, Tab the one that needs you most, `i` goes home,
  `q` quits the TUI and leaves every session running, and `?` shows every key.
- Fleet bar: on the last row while attached, one glyph per session, and the count that need you.
- Restore: `R` on home starts again each saved session that stopped with the daemon. Can't be
  driven: `up --restart` starts a new daemon in a new home, with an empty fleet.
- Refused restore: when the daemon refuses `R`, a notice on home says why. Can't be driven: no
  `bun verify` command makes the daemon refuse a restore.

## How a user reaches it

- `ctrl+space` on home or in an attached session. It closes the list again, as Esc does.

## How to drive it

Open the list:

```wringer
bun verify terminal start atc
bun verify terminal wait --text 'n  new'
bun verify terminal press ctrl+space
```

Spawn two sessions with different starts to show two marks. A stand-in reads its start as it boots,
after the spawn has answered, so wait for each session's mark before you change the start:

```wringer
bun verify action spawn-session --name wv-list-a
bun verify terminal wait --text 'needs you: needs permission'
bun verify action set-stand-in-start --start turn-done
bun verify action spawn-session --name wv-list-b
bun verify terminal wait --text 'turn done'
bun verify action set-stand-in-start --start permission
```

Read the list with `terminal screen` after each key. Use `terminal press down` and `up` to move the
selection. Read the stored pin before and after `p`:

```wringer
bun verify db query "select name, pinned from fleet where name like 'wv-list-%'"
```

Send `G` with `terminal type --text G`, and `Ctrl-D` and `Ctrl-U` with `terminal press`, then read
which row the screen marks. To check that the `standard` keymap has none of the three, set
`"keymap": "standard"` by following the [spawn-session](feature-spawn-session.md) map, and start a
new terminal.

## Gotchas

- `ctrl+space` opens and closes the list, so press it once, then wait for `sessions`.
- `?` replaces the panel with the key help; Esc or `?` brings the panel back.
- When your worktree holds code newer than the run's daemon, the panel's key line says
  `daemon runs an older build`. Run `bun verify up --restart` rather than pressing `u`.
