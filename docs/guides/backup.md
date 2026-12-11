# Backing up and restoring the daemon

Back up `atc.db` to recover your fleet after losing or replacing the daemon's state directory. Save
conversation history separately, including the daemon's pi databases. Restore the files while the
daemon is stopped. For other data to back up, including HTTP MCP sign-ins in `mcp-auth.db`, see
[State and stores](../architecture/overview.md#state-and-stores).

## Take a backup

1. On the daemon's host, use a new filename in an existing backup directory to keep earlier backups.
   If you are saving conversation history too, let active turns finish and pause new work until you
   have copied the conversation files.
2. While the daemon is running, use `atc backup` to copy `atc.db` in one SQLite transaction.

   ```bash
   atc backup ~/backups/atc.db
   ```

   Keep the backup after the command reports success. If the command fails, fix the error and retry
   at a new path before relying on the copy.

3. For pi sessions, [stop the daemon](#restoring-a-backup) and wait for it to exit. Copy
   `~/.local/state/atc/pi/` into the backup directory. Keep the whole directory, with each
   `<session-id>/store.sqlite` under its original session ID.
4. For other agents, save the transcripts on the hosts where those agents ran.
5. If you stopped the daemon to back up pi conversations, start it again after copying them.

## Restoring a backup

1. Close local atc clients before stopping the daemon, and leave them closed during the restore.
   Opening the TUI can start an unmanaged daemon. If you run the daemon under systemd, stop it with
   `systemctl`.

   ```bash
   systemctl --user stop atc-daemon.service
   ```

   Otherwise, end the `atc daemon` process and wait for it to exit. When moving to another host,
   leave the source daemon stopped because both copies use the same daemon ID.

2. Create `~/.local/state/atc/` if needed. Move any existing `atc.db`, `atc.db-wal`, `atc.db-shm`
   and `atc.db-journal` together to a separate directory because old SQLite sidecars can interfere
   with opening the restored database. Keep the files for rollback. Restore `atc.db` from the
   backup.

   ```bash
   install -m 600 ~/backups/atc.db ~/.local/state/atc/atc.db
   ```

3. To recover pi conversations, move any existing `pi/` directory aside and copy the saved directory
   back under `~/.local/state/atc/`. Restore other agents' transcripts to their original locations
   on the hosts where those agents ran. You need the conversation files to open a session's history,
   even when the session appears in the list.
4. If you run the daemon under systemd, start it with `systemctl --user start atc-daemon.service`.
   For an unmanaged daemon, open `atc`. If you disabled `restoreFleetOnRestart`, press `R` on the
   home screen.
5. Check that you can find the sessions you expect and open their conversations. If a listed session
   cannot resume, see
   [session recovery](../architecture/sessions/recovery.md#session-registration-and-revival). If the
   daemon's address changed, update its [gateway registry entry](gateway.md#the-registry) and keep
   the daemon ID from the backup.
