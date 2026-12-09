# kill-and-end

From the session list, a person kills a session to stop its agent and keep it listed, revives it to
start the agent again with its conversation, and ends it to stop it and remove it for good.

## Sub-features

- Kill: `K` on a live session asks `kill <name>? · y / n`. `y` stops the agent; the row stays,
  marked `○` and `killed`, and its `fleet` row turns `exited` 1.
- Revive: `P` on an exited session starts its agent again with `--resume` and its agent session id,
  and attaches it.
- End: `X` on a live or an exited session asks
  `end <name>? stops the agent and removes it from the list · y / n`. `y` removes the row from the
  list and from the `fleet` table. `K` on an exited session ends it too. Any key but `y` keeps the
  session, and the list stays open.
- Copy a resume command: `y` copies a command that resumes the session outside atc, and `Y` copies
  it and kills the session. Can't be driven: no command reads the clipboard.
- Sleep and wake an imp on a kill. Can't be driven: the run has no imp target.

## How a user reaches it

- `ctrl+space` opens the list; the arrow keys select the row.

## How to drive it

Spawn one session, open the list, and kill it:

```wringer
bun verify action spawn-session --name wv-kill
bun verify terminal start atc
bun verify terminal wait --text 'n  new'
bun verify terminal press ctrl+space
bun verify terminal type --text K
bun verify terminal wait --text 'kill wv-kill?'
bun verify terminal press y
bun verify terminal wait --regex '○!? +wv-kill'
```

Then send `P` with `terminal type`, and wait for the `FAKE_CLAUDE_UP` line that holds `--resume`.
Kill it again, send `X`, answer `y` at `end wv-kill?`, and wait for `no sessions`. Read the stored
row after each step:

```wringer
bun verify db query "select name, exited from fleet where name = 'wv-kill'"
```

## Gotchas

- `K` and `X` act on the selected row, and the list moves exited rows to the bottom. With more than
  one session listed, check the selection before you answer `y`.
- After `n` at a question, the list stays open, and `ctrl+space` would close it: send the next key
  straight away.
- Match the mark with a regex, because a `!` can follow the `○`: it marks a change the TUI user has
  not looked at.
