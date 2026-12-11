# 0003: The TUI composites attached sessions

- Date: 2026-11-21
- Decided by: the owner
- Status: decided

## Decision

The TUI feeds output from the attached session into its own terminal emulator. The TUI draws the
emulated screen behind the session list, fleet bar and other interface elements. It forwards only
selected escape sequences to the user's terminal, such as those that set the clipboard or window
title.

## Why

- The TUI needs each cell's character and colours to dim the session behind the session list.
- The TUI draws the screen itself so that session output cannot move or overwrite the fleet bar on
  the terminal's last row.

## Rejected alternatives

| Option                                                                                      | Why not                                                                                                                 |
| ------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| Send session output straight to the terminal and draw the list as an opaque panel.          | The TUI cannot dim the session behind the list. Session output can still overwrite the last row.                        |
| Send session output straight to the terminal and reserve the last row with a scroll region. | An agent can set its own scroll region and scroll the last row.                                                         |
| Request each frame from the daemon's emulator.                                              | The TUI would make a round trip to the daemon for each frame. The daemon would send both the screen and session output. |

See [The TUI compositor](../architecture/tui/compositor.md).
