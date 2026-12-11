# The TUI compositor

The TUI draws the agent's terminal and its own views as one frame in the user's terminal. When you
open the session list, the TUI dims the session and keeps updating its local terminal emulator.
Agent output scrolls above the fleet bar. The compositor compares the combined frame with the last
one it wrote. The TUI switches input modes when focus changes, even when the session stays visible
behind the list.

```mermaid
flowchart LR
    Output[Agent output and replay] --> Session[Session emulator]
    Session --> Compose[Compositor]
    Views[TUI views] --> Compose
    Compose --> Diff[Frame diff]
    Diff --> Terminal[User's terminal]
```

A terminal emulator interprets terminal output and keeps the resulting screen, cursor and modes. A
frame is a grid of character cells with their styles and links. The fleet bar summarizes session
activity at the bottom of the window.

See [terminal attachment](../sessions/terminal-attachment.md) for how the daemon chooses shared
terminal dimensions and supplies a replay.

## The session emulator

Accept terminal events only for the current daemon and session pair so delayed output from a
previous attachment cannot appear in another session. During full replay, the TUI drops live output
until the final replay chunk arrives and skips any output the replay already covers. Keep resets and
resizes in the emulator's parse order, because the same bytes can wrap and scroll differently at
another size.

Send emulator replies back to the session that asked. Use the emulated cursor position in cursor
replies and the TUI's stored colours in default colour replies. The daemon answers `OSC 7501` status
queries, so the emulator leaves them unanswered. Limit direct writes from agent output to bells,
titles, notifications and clipboard writes. The emulator consumes clipboard reads to protect the
user's clipboard. Draw the session layer as cells so graphics such as sixel images stay out of the
frame.

## Layers and the bottom row

Compose from a blank grid the size of the user's terminal so cells from an old view cannot survive a
switch. The TUI draws the session, home, or a separate emulator for text views such as help and
prompts. While the list is visible, the TUI dims the backdrop and keeps updating any session behind
the list. The list can fade out over home or a session.

The TUI requests one row less than the window height, with a minimum of four rows. When a session is
visible, the notice layer overlays the bottom row within the screen emulator's bounds. Keep that row
clear of the list and give notices and connection warnings priority over the fleet bar. Without a
session on screen, the base view manages the bottom row.

## Frame and cursor updates

The frame clock combines redraw requests with deadlines from visible layers. When the frame clock
skips late animation ticks, it keeps redraw requests and schedules a final draw. Before drawing,
wait until parsing finishes for TUI screen writes and any full replay in progress. If a draw has
waited a frame interval for ordinary session output, let it proceed so a busy session keeps
updating.

Compare cells against the last frame sent. Clear and repaint on the first frame, after a size change
or when a TUI text view writes `CSI 2 J`. Treat wide characters as units when clipping emulator
rows, painting list edges and diffing frames. Send cell and cursor updates in one
synchronized-output write so the terminal can present them together. Use the session emulator's
cursor when the session has focus and the screen emulator's cursor otherwise. Hide the cursor while
the list is visible, including during its closing fade. Skip the write when the last frame is valid
and both the cells and cursor match.

## Colour and input modes

Choose colour depth from `COLORTERM` and `TERM`, and reduce colours to that depth when writing the
frame. Use the terminal's reported foreground and background to blend cells. Use fallback colours
when the terminal does not report them. Preserve default backgrounds when fading non-inverse
backdrop cells so a transparent terminal keeps its background. At 16 colours, dim the backdrop with
the terminal's dim attribute and keep the panel on the default background.

The TUI probes for colours, Kitty keyboard support and terminal status reports at startup. End
discovery when the TUI processes the device attributes reply or the short timeout expires. Consume
recognized replies even after discovery ends so a late reply cannot reach the agent as input. Keep
the stored colour if a reply contains an invalid colour value.

Mirror the emulator's input modes while the session has focus. Use the TUI's default modes on focus
loss, even if the list still shows the session. Set the active Kitty keyboard flags in place so
focus changes leave no stack entries. Require confirmed terminal support both to set Kitty flags and
to answer the agent's Kitty query. When the focused session enables mouse tracking, use the
emulator's dimensions to drop complete out-of-bounds mouse reports. Skip mouse filtering inside
recognized bracketed pastes. On exit, reset the mirrored modes, return to the normal screen and show
the cursor.
