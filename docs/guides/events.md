# Events

The daemon broadcasts a wire event for every change to the fleet, such as a session added, a state
change, an attach, a rename, a permission request, and each daemon restart with its result. Each
event is one JSON line, identical for every consumer. The event names and shapes are in the
[protocol](../architecture/protocol/protocol.md#events). Read the stream through daemon hooks, which
run your own commands, through `atc events`, which prints it to stdout, or by connecting to the
events socket yourself.

## Daemon hooks

The daemon runs your commands when events happen. You can focus another window when a session needs
you, or tell another tool which session was just attached. Configure them in the `hooks` map of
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
| `command`   | required | The shell command to run. The daemon skips an entry that has none.                                  |
| `directory` | none     | Only fire for sessions whose repo root or working directory sits at or under this path (`~` works). |
| `timeout`   | `10000`  | Milliseconds before a still-running hook is killed.                                                 |

The daemon starts each hook and does not wait for it. It logs a nonzero exit and ignores it, so a
broken hook cannot break the daemon or hold up an event. The `directory` match uses the session as
it was when the event happened, so a directory-scoped hook still fires when a matching session is
removed. Events that carry no session, such as `PermissionResolved`, skip `directory`-filtered
entries.

## `atc events`

`atc events` prints the stream to stdout as one line of
[newline-delimited JSON](https://github.com/ndjson/ndjson-spec) per event. It starts with the
current sessions as `SessionAdded` lines, then prints every event after them until the daemon goes
away. Pipe it into `jq` or into any program that reads stdin:

```sh
atc events | jq -r 'select(.ev == "SessionState") | .session.name + " -> " + .session.state'
```

When no atc daemon is running, `atc events` exits nonzero with a hint instead of starting one. When
the daemon closes the stream before it sends an event, `atc events` prints an error and exits
nonzero. A script that watches the stream can tell a refused stream from a quiet one by that exit
code.

Add `--pretty` to read the stream in a terminal. You get one aligned line per event in place of the
raw JSON, as in this sample.

```text
14:02:11 added      rex-setup         idle     turn done
14:02:40 state      ideal-migration   working  Running tests
14:02:52 permission ideal-migration   asks     Allow Bash: gh pr merge 42?
14:03:05 permission ideal-migration   allowed
14:04:58 renamed    rex-setup         -> rex-pane-fix
```

Each line holds four columns: the time the event arrived, the event name without its `Session`
prefix (`SessionAdded` shows as `added`), the session name, and the details. The details of `added`
and `state` lines are the session's state and its last message. A `renamed` line shows the new name,
a permission request shows `asks` and the request, and a permission answer shows the decision.

A session that is waiting on you has the state `needs_you`. The pretty output leaves out
`SessionOutput`, `SessionResized` and `SessionDesync` lines, and prints a line that is not JSON as
it came.

When stdout is a terminal, `needs_you` states and permission requests print in yellow, `exited`
states print dim, and each line is cut to the terminal width. When stdout is a pipe or a file, or
`NO_COLOR` is set, the output has no colour and no cut. Pipe the raw form into `jq` or another
program, because `--pretty` is for reading.

## The events socket

`atc events` reads `$XDG_RUNTIME_DIR/atc-events.sock`, and any program can connect to that socket
directly. Connect and read: the socket needs no handshake and no version negotiation, and the daemon
ignores anything you write to it. On connect you receive the same fleet snapshot as `SessionAdded`
lines, then live events. A process inside an atc session can read it too, such as a coordinator's
background watch.

A subscriber written against one atc version keeps working across upgrades: every line carries the
protocol version, and unknown fields are ignored by contract. The
[protocol](../architecture/protocol/events.md#the-events-socket) has the delivery contract: bounded
per-subscriber queues, disconnect on overflow with a fresh snapshot on reconnect, and no
`SessionOutput`, because a session's screen bytes go only to the clients attached to it.
