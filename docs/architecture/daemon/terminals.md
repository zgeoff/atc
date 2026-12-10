# Terminals

Each pty session's agent runs on a pseudo-terminal the daemon owns, and the daemon reads every byte
the agent prints, whether or not a client is attached. Those bytes feed a screen model per session,
a headless terminal emulator (`@xterm/headless`) that holds the current screen and a short
scrollback. The screen model is what makes attaching instant: a client that attaches gets the screen
as it stands, without waiting for the agent to repaint itself. A slow client never stalls the
pseudo-terminal reader or any other client.

[Sessions](./sessions.md) covers what a session is, and the [protocol](../protocol/protocol.md)
covers the connection the output rides.

## Attaching

A client attaches to one session at a time, the session it shows, and only attached clients and
[watchers](#watching) receive that session's output, so an unfocused session costs a client nothing.
The terminal client detaches when it leaves a session for its overlay or for another session, so a
session it no longer shows takes no part in the [effective size](#several-clients-on-one-session).

1. The client sends its terminal size with the attach. The daemon applies the session's new
   effective size first, so the replay renders at the size the client will see.
2. The daemon waits for the screen model to finish parsing the output it holds, then sends a replay:
   a screen clear, the serialized visible screen, and the input modes the agent turned on, such as
   mouse reporting and the keyboard protocol.
3. Live output follows the replay. The replay goes out as ordinary output events, so the client
   cannot tell replay from live output and needs no separate path for it.

## Full replay

A client that attaches with `replay: 'full'` gets the session's whole emulator state, as
`SessionReplay` events, in place of the visible screen. Each daemon lists the features it supports
in its hello, the first message on a connection, and a client sends `replay` only to a daemon whose
list holds `full-replay`. The replay holds, in order:

1. a full reset, then the kitty keyboard stack of each screen, from the
   [input mode tracker](../tui/compositor.md#the-input-mode-tracker);
2. the visible rows of the normal buffer, with its tab stops, the cursor and pen (the colours and
   attributes for the next text) that DECSC saved, its scroll region and origin mode, then its
   cursor. The scroll region and origin mode each move the cursor home, so the cursor goes after
   them. The scrollback stays out, so a replay stays near the size of two screens;
3. the alternate buffer, with the same state, when the agent is on it. The replay switches to the
   alternate buffer with mode 1047, because 1049 would save the cursor again over the normal
   buffer's saved cursor;
4. the runs of cells that `@xterm/addon-serialize`, which writes the buffers, gets wrong, written
   again: OSC 8 hyperlinks, the double, curly, dotted and dashed underlines, and the underline
   colour;
5. a wrap pending at the last column: the replay prints the row's last cell a second time, which
   leaves the cursor waiting to wrap;
6. the DEC line-drawing charsets and the active charset, then the current pen;
7. the cursor's visibility and shape, and the wrap, insert and reverse-wrap modes;
8. the other input modes, from the input mode tracker.

The daemon's screen model and the client's emulator both measure graphemes with xterm's Unicode
graphemes addon, so an emoji takes the same columns on each side.

Output events carry a sequence number, `seq`, per session, so a client can detect a gap. The replay
arrives in bounded chunks, cut between characters. Each chunk carries the `seq` of the last output
the replay holds, and the last chunk carries `done`. The client then applies only the output events
with a greater `seq`.

When the daemon drops an attached client's output, it sends a desync event and then repaints the
client's screen, as [Backpressure](#backpressure) describes. A [watcher](#watching) gets the desync
event alone. To a client that attached with `replay: 'full'`, the daemon sends a full replay in
place of that repaint. A client that attached without it gets the visible screen as ordinary output,
as [Attaching](#attaching) describes.

The screen model lives in memory only. A session that ends keeps its last screen until the daemon
drops the session, so a caller can still read a dead session's last screen as plain text, through a
screen read.

## Watching

A watcher receives a session's output without attaching to it, so it never types, never resizes, and
never counts toward the session's size. Watching is how a read-only viewer, such as a web page that
shows a session's terminal, follows a session without shrinking it for the people attached to it.

The daemon answers a watch with the replay itself, the session's size, and the sequence number of
the last output the replay holds. A watcher starts on a fresh terminal, so its replay holds the
normal buffer and then, when the agent runs on the alternate buffer, the switch to it and its
screen; the agent's later switch back then shows the normal screen. The daemon adds the watcher
before it captures the replay, so output the agent prints during the capture reaches the watcher as
events. Every event at or below the answer's sequence number is already in the replay, and the
watcher drops it. The first event above that number continues the screen with no gap and no repeat.

A watch leaves the session's attach record alone: a watch marks nothing read, and the daemon
announces neither the watch nor its end. A dropped-output repair sends a watcher the desync event
without the repaint, because a repaint sent as output events has no boundary the watcher could tell
from live output. The watcher watches again for a fresh replay instead.

## Backpressure

Every connection has a bounded outbound queue, and the queue never cuts a line in half. Bun's socket
write accepts only part of a buffer when the kernel is full, so the queue holds the rest and flushes
it when the socket drains. What happens on overflow depends on what overflows:

- **Terminal output is droppable.** When a chunk of a session's output does not fit in a client's
  queue, the daemon drops it and every later chunk of that session for that client, and counts the
  bytes. The queue still sends the output it holds. Once the queue drains, the daemon sends a desync
  event with the count, then a full repaint from the screen model. A lagging client wants the
  current screen, not the backlog it missed, and the repaint replaces every dropped chunk, so a
  stream cut in the middle of an escape sequence never corrupts the client's terminal.
- **A full replay goes in whole.** The daemon counts none of a replay's bytes against the queue, so
  a replay larger than the queue reaches the client complete, with the session's later output behind
  it. The client shows none of a replay before its last chunk, so a cut replay would show nothing.
- **The queue holds one unsent replay per session.** A newer replay of a session drops an older one
  that has not started sending, and the session's queued output at or below the newer replay's
  `seq`. A replay that has started sending goes out whole first.
- **Control is not droppable.** A response or a state event that overflows the queue means a bug or
  a hostile peer, so the daemon closes the connection.
- **A headless session has no stream to attach to.** The daemon refuses an attach to a session with
  no pseudo-terminal, so a caller reads a headless run through its transcript and its latest result.
  The transcript on disk is the durable copy.

Control and output share one ordered socket, so ordering between input, resize and output holds by
construction. The daemon splits large output into chunks under the line cap, and a response waits
behind every chunk queued before it.

## Several clients on one session

Any number of clients can attach to one session and type into it. These rules cover the conflicts
that occur in practice, without a write-lock protocol:

- **Input atomicity.** A client sends one complete key event or paste per input request, and the
  daemon writes each payload to the pseudo-terminal whole. The daemon decodes each client's input
  separately, so a multi-byte character split across reads survives.
- **Effective size.** The session's terminal size is the smallest width and height across its
  attached clients. The daemon debounces size changes and skips a resize that leaves the size as it
  is, so two clients resizing in opposite directions cannot cause a storm of window-change signals.
- **Line atomicity.** A typed line and its submit key go out in order with no other input between
  them, as the next section describes.

A host without the resize capability keeps its terminal at the size it started with, while the
session's screen model follows the attached clients.

## Submitting a line

Raw input goes to the pseudo-terminal exactly as sent. Submitting a line instead types text as one
line and submits it the way the session's agent accepts a line, which the agent's adapter plans.
Every agent CLI treats a newline that arrives inside a burst of input as part of the text, so a line
typed with its own newline stays unsent in the composer. The plan differs per agent:

- **Claude Code and gateway agents** get the text between bracketed paste markers, then a carriage
  return as a second write. The markers make the text one paste, so the carriage return reads as
  Enter however the writes arrive. A line that opens with a slash command and an argument goes out
  as typed keys for the command name and a paste for the argument, because Claude Code takes a long
  paste as pasted text, and a slash command pasted whole would reach the model as a message.
- **Codex** gets the command name and the argument as separate pastes with a pause between them,
  because Codex drops keys typed just before a paste, shows a long paste as a placeholder, and stops
  reading its terminal after a read that completes an input event.
- **Grok** gets every line pasted whole, since it runs a long pasted slash command as a command.

The daemon strips paste markers from the text, so the text cannot end its own paste. It reads from
the screen model whether the agent has turned bracketed paste on. Until it has, the text goes
unmarked and can merge with its carriage return into one burst, so the daemon cannot promise the
line is submitted. While a line waits out a pause its agent needs, the daemon queues the session's
other input and writes it after the line's submit key.

A session that is `blocked` with the wait reason `permission` refuses a submitted line with
`permission_pending`, whatever its agent, as long as the agent's adapter reads menus. A line that
waits behind another line, or behind a pause, is checked again before each write, so a prompt that
opens in the meantime stops it before its Enter. A permission menu confirms its highlighted option
on the carriage return that ends the line, and the refusal points at the
[`atc_terminal_choose` tool](../remote/mcp.md#tools), which [answers the prompt](#answering-a-menu)
instead. A session whose adapter reads no menu takes the line, because nothing else could answer its
prompt. The refusal starts only when the agent reports the prompt, which Claude Code does some
seconds after the prompt opens, so a line submitted inside that window is not refused.

A submitted line's answer means the daemon wrote the line and its submit key, not that the agent
took it. When the agent reports turns, the answer also holds the number of the turn the line starts,
and you can read that turn back with `session.get`. A headless session takes the line as the prompt
of a turn queued behind any running one.

## Answering a menu

A client reads the menu an agent waits on from the screen model, and picks one option by its number
and its label. The agent's adapter reads the menu from the screen text, so only an agent whose
adapter reads menus takes a choice. The adapters of Claude Code, Codex and Grok read menus, and each
returns the same shape: the text above the options, and for each option its label, its box, the
number the agent prints beside it when there is one, and whether the cursor sits on it. Each adapter
also gives the keys that move the cursor up and down, confirm the option and dismiss the menu, so
the daemon drives any agent's menu the same way. The [contract](../protocol/contract.md) holds the
error codes this section names, such as `menu_changed`.

The `option` a client picks counts from 1 in the order the menu lists its options, whatever numbers
the agent prints. Each option the agent numbers carries the number it prints as `printed`, such as
Claude Code's and Codex's `1.` or Grok's `2`.

Codex and Grok report the session as blocked at every prompt they draw, so the daemon reads their
menus only while the session is `blocked`. A prompt quoted in the agent's output can match the
reader's text, but the agent never reports it. On a session that is not blocked, a read returns no
menu, and a choice is refused with `menu_changed` before the daemon presses a key. Claude Code
reports `idle` while some of its own dialogs are open, so the daemon reads its menus in any state.

- **Claude Code** reads the menu as the last `❯` cursor on the screen and the option lines beside
  it, with the text above them up to the dialog's border. Claude Code also draws each prompt with
  `❯`, in the prompt box and in the conversation, a prompt a plugin delivers included. It puts that
  `❯` at the start of the line, and every dialog indents its options, so a cursor at the start of
  its line is no menu.
- **Codex** draws numbered options with `›` on the one under the cursor and the key that picks each
  at the end of its line, such as `(y)`. Arrow keys move the cursor, Enter confirms the option under
  it, and Escape dismisses the prompt. The reader reports a menu only when the footer
  `Press enter to confirm or esc to cancel` is the last line on the screen and one of Codex's
  approval questions sits above the options: run a command, grant permissions, make edits, or send
  input to the existing terminal. The question, indented by two spaces, sits directly under the
  history entry that starts with `•` and `Running`, `Waiting` or `Edited`, or opens the screen, with
  only blank rows and wrapped command rows that start with `│` between them, and the options are
  numbered from 1 in order. A numbered list in ordinary output is no menu, and neither is an
  approval quoted in the transcript under a line of text or under a history entry that ends in a
  colon. An option that wraps onto further rows reads as one option. The text of the menu runs from
  the history entry that starts with `•` down to the options, wrapped rows of a command included,
  with each row's own leading spaces, so two commands whose long header Codex clips, or whose quoted
  argument differs by a space, never read as the same menu.
- **Grok** draws a permission prompt in a box, with `(●)` on the option under the cursor and `(○)`
  on the others, and a number before the marker on every option but the last. The reader reports a
  menu only when the last non-blank row is the footer, under a box that ends with a bare box row
  directly under its last option. The footer, such as `2/4:select`, names the first and last printed
  numbers, the number keys that pick an option. It stays the same wherever the cursor sits. Exactly
  one option sits under the cursor, and the printed numbers run one after another. An option that
  wraps onto a second row reads as one option. Arrow keys move the cursor, Down reaches the last
  option, and Up stops at the first. Enter confirms the option under the cursor. Grok has no key
  that dismisses the prompt, since Escape shows its scrollback and Ctrl+c cancels the turn, so
  Escape on the Grok menu the caller read is refused with `unsupported`, and Escape on a menu that
  has gone or changed is refused with `menu_changed`. The folder-trust dialog has no cursor and no
  numbers: each option is a label with a key letter at the right. The reader needs the question
  `Do you trust the contents of this directory?` with only blank rows above it, then only the folder
  path and Grok's warning, then the option rows one under another, then Grok's version line and
  nothing else. The daemon picks an option by pressing its letter, with no arrow keys, and a choice
  returns that letter as `pressed`.

Claude Code draws a long list, such as the new MCP servers list, a few rows at a time, and marks the
first and last rows with `↑` and `↓` in the cursor's column when options sit out of view. A taller
terminal shows no more rows, because Claude Code caps the window at a fixed count. So a read that
finds a mark reads the whole list with arrow keys. It waits for the screen to go quiet, as a choice
does, moves the cursor up to the first option, then down one option at a time, and moves it back to
where it started. The cursor's own row hides its mark, so the read finds the end of the list when
the cursor passes the last option, onto the item after the list or back to the first option. A list
that fills its window with the cursor on its last row shows no mark at all, though options may sit
below it, so the reader treats it as one that may scroll and the read walks it too. The read holds
the session's other input while it runs and never presses Enter or Escape.

The daemon keeps the whole menu for the session, and numbers each later read that shows part of it
by the option's place in the whole list. A later read or a choice made while the list sits scrolled
therefore presses no key to learn the numbers. A read that finds no menu, or a menu that is not part
of the kept one, drops it, and so does a new terminal for the session, so a list that closes and
opens again is read afresh. A choice drops it too before it presses Enter or Escape, and so does any
input from outside a menu read or choice, because each can open another list with the same text and
the same rows in view. A part of the list whose labels match in more than one place gets no number
from the kept menu, since the screen cannot show which place the cursor is in.

A menu read returns a token built from the whole menu's text, its labels, its key letters and its
ticked boxes, and a choice carries that token. The cursor is left out of the token, so the choice's
own arrow keys never change it. The daemon runs a choice in five steps, and holds the session's
other input until the last one:

1. It reads the whole menu again and refuses the choice with `menu_changed` when the token differs,
   or with `menu_label_mismatch` when the option's label differs, before it writes anything.
2. It waits until the agent has printed nothing for longer than Claude Code holds a dialog that has
   just opened, then checks the menu again. During that hold Claude Code refuses Enter, and when the
   hold ends it moves the cursor back to the dialog's default option, so a choice made inside the
   hold could pick the default.
3. It presses the arrow key toward the option and waits for the screen to show the cursor on the
   next option. A changed menu stops the choice with `menu_changed`, and a cursor that does not move
   stops it with `menu_busy`.
4. Once the cursor sits on the option, it presses the adapter's confirm key, Enter for all three
   agents. On a menu with no cursor it presses the option's key letter in this step and skips the
   arrow keys of step 3. Enter on an option with a box ticks or clears the box and keeps the menu
   open, so a box menu takes one choice per box and one for its confirming item.
5. It answers with the whole menu the screen shows once it stops changing, or none. A new list that
   scrolls past the screen is read whole first, so its token is the one the next choice carries.

Every refusal comes before Enter, so a refused choice never picks an option. Escape is the one other
key a client can press through a menu choice, and it carries the token too, because Escape on Claude
Code's folder-trust dialog exits the agent. A menu whose adapter has no dismiss key refuses Escape
with `unsupported`.
