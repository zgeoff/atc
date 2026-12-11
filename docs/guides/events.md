# React to session events

Use a daemon hook to start a command for a matching session. Run `atc events` to watch a local fleet
or feed its live events to a script. If your script needs to catch up after a disconnect, use the
[event trail](../architecture/requests/event-delivery.md).

## Daemon hooks

1. To log attachments for sessions whose repo root or working directory is at or below
   `~/projects/cedar`, add this `SessionAttached` hook to the `hooks` map in
   `~/.config/atc/config.json`.

   ```json
   {
     "hooks": {
       "SessionAttached": [
         {
           "directory": "~/projects/cedar",
           "command": "cat >> \"$HOME/atc-attachments.jsonl\""
         }
       ]
     }
   }
   ```

2. If the daemon is running, send it `SIGHUP` to reload the config. Otherwise, start it. If reload
   fails, check the daemon log. See
   [daemon config reload](../architecture/execution/config-reload.md).
3. Attach to a session in the directory and check `~/atc-attachments.jsonl` for a new
   `SessionAttached` record. When you replace `cat` with your own command, read the event JSON from
   stdin and the event name from `$ATC_EVENT`. The command runs on the daemon host, and atc discards
   its stdout and stderr.

If the file stays empty, check the event name and the session's paths. You can match a removed
session's directory in a `SessionRemoved` hook. For an event with no session scope, such as
`PermissionResolved`, omit `directory`. Check the daemon log to see whether the command failed to
start or exited nonzero. If the command needs more than 10 seconds, set its `timeout` in
milliseconds.

## Watch events from a shell

1. Run `atc events --pretty` as the daemon owner on the daemon host. Expect readable output that
   lists the current sessions first, then shows activity. If the fleet is empty, expect output only
   when activity starts. If the command cannot connect, check that the daemon is running and that
   your shell uses the daemon's runtime directory.
2. In a second terminal, filter the event stream for state changes. Change a session's state to
   check that your filter prints its name and state.

   ```sh
   atc events | jq --unbuffered -r 'select(.ev == "SessionState") | [.session.name, .session.state] | @tsv'
   ```

3. If the stream ends, run the command again for a fresh snapshot. The daemon can close the stream
   if the reader falls behind. Treat any end of stream as a possible gap, even when `atc events`
   exits successfully. If your script checks the exit status through a pipe, enable `pipefail` in a
   shell that supports it.

## Read the events socket directly

1. Connect as the daemon owner to `atc-events.sock` in the daemon's `XDG_RUNTIME_DIR`. If the daemon
   runs without `XDG_RUNTIME_DIR`, look in `~/.local/state/atc/` under the daemon owner's home. The
   Unix socket has mode `0600`.
2. Start reading JSON lines as soon as you connect. You get a `SessionAdded` record for each current
   session, followed by live events. Test your reader when you upgrade atc. For the daemon request
   contract, see the
   [major-version compatibility decision](../decisions/0002-clients-and-daemons-talk-across-minor-versions.md).
