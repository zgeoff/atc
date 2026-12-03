# Events

Everything the fleet does broadcasts as a wire event — sessions added, state changes, attaches,
renames, permission requests, and each daemon restart with its result. Each event is one JSON line,
identical for every consumer; the [protocol](../architecture/protocol/protocol.md#events) defines
the event names and shapes. Three consumers ride the stream: daemon hooks for running your own
commands, `atc events` for a stdout feed, and the events socket for a direct subscription.

## Daemon hooks

The daemon runs your commands when fleet events happen — focus another window when a session needs
you, tell another tool which session just got attached. Configure them in the `hooks` map of
[`config.json`](./configuration.md), keyed by event name:

```json
{
  "hooks": {
    "SessionAttached": [{ "command": "jq -r .session.cwd | xargs my-focus-script" }],
    "SessionState": [{ "command": "notify-atc", "directory": "~/projects/ork", "timeout": 3000 }]
  }
}
```

Each command runs through `/bin/sh -c` with the event's JSON on stdin and the event name in
`$ATC_EVENT`.

| Field       | Default  | Meaning                                                                                             |
| ----------- | -------- | --------------------------------------------------------------------------------------------------- |
| `command`   | required | The shell command to run. An entry without one is left out.                                         |
| `directory` | none     | Only fire for sessions whose repo root or working directory sits at or under this path (`~` works). |
| `timeout`   | `10000`  | Milliseconds before a still-running hook is killed.                                                 |

Hooks are observational and fire-and-forget: the daemon never waits on one, and a nonzero exit is
logged and ignored — a broken hook cannot break the daemon or gate an event. The `directory` match
uses the session as it was at the emit site, so a directory-scoped hook still fires for the removal
of a matching session. Events that carry no session, such as `PermissionResolved`, skip
`directory`-filtered entries.

## `atc events`

`atc events` prints the stream to stdout, one NDJSON line per event: first the current fleet as
`SessionAdded` lines, then every event behind it, until the daemon goes away. Pipe it into `jq` or
your own daemon:

```sh
atc events | jq -r 'select(.ev == "SessionState") | .session.name + " -> " + .session.state'
```

When no atc daemon is running, `atc events` exits nonzero with a hint instead of booting one. When
the daemon closes the stream before it sends an event, `atc events` prints an error and exits
nonzero, so a watch never mistakes a refused stream for a quiet one.

Add `--pretty` to read the stream in a terminal. You get one aligned line per event in place of the
raw JSON, as in this sample.

```text
14:02:11 added      rex-setup         idle     turn done
14:02:40 state      ideal-migration   working  Running tests
14:02:52 permission ideal-migration   asks     Allow Bash: gh pr merge 42?
14:03:05 permission ideal-migration   allowed
14:04:58 renamed    rex-setup         -> rex-pane-fix
```

Each line shows the time it arrived, the event, the session name and a short tail. A session that
needs you shows as `needs_you`. You never see `SessionOutput`, `SessionResized` or `SessionDesync`,
and a line that is not JSON prints as it came. On a terminal, sessions that need you and permission
requests show in yellow, exited states dim, and each line is cut to the terminal width. Set
`NO_COLOR` to turn off the colour and the cut. Pipe the raw form into `jq` or another program.

## The events socket

`atc events` is a thin reader over `$XDG_RUNTIME_DIR/atc-events.sock`, and any program can connect
to that socket directly — no handshake, no version negotiation, no requests. The daemon ignores
anything written to it. On connect you receive the same fleet snapshot as `SessionAdded` lines, then
live events. A process inside an atc session can read it too, such as a coordinator's background
watch.

A subscriber written against one atc version keeps working across upgrades: every line carries the
protocol version, and unknown fields are ignored by contract. The
[protocol](../architecture/protocol/events.md#the-events-socket) covers the delivery contract —
bounded per-subscriber queues, disconnect on overflow with a fresh snapshot on reconnect, and no
`SessionOutput` (screen bytes stay attach-scoped).
