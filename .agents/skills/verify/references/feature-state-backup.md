# state-backup

The owner runs `atc backup <path>` on the daemon's host to copy the running daemon's state database,
`atc.db`, to a file. The daemon writes the copy itself, as one SQLite snapshot, so it stays
consistent while sessions change.

## Sub-features

- Backup: `atc backup <path>` prints the bytes it wrote and the path, and exits 0. Only the owner's
  user can read the copy.
- Replace: a path that holds a file gets the new copy once the whole copy is on disk.
- Refusals: the command exits 1 with the reason on stderr when no daemon runs, and refuses a path
  that is the daemon's own database or one of its log files, or that sits in a folder that does not
  exist.
- Restore: the owner puts the copy in place of `atc.db` while no daemon runs. Can't be driven:
  `up --restart` starts a new daemon in a new home, so the copy never goes back to the daemon it
  came from.

## How a user reaches it

- `atc backup <path>` in a shell on the daemon's host. The
  [backup guide](../../../../docs/guides/backup.md) describes it.

## How to drive it

Spawn a session so the database holds a row:

```wringer
bun verify action spawn-session --name wv-backup
```

Read the run's home with `bun verify status --get endpoints.home`, and back up into it, so the copy
replaces no file outside the run. Run `bun verify cli run -- backup <home>/wv-backup.db`. Read the
copy's rows with
`bun verify exec -- sqlite3 -readonly <home>/wv-backup.db "select name, exited from fleet"`, and its
file mode with `bun verify exec -- stat -c %a <home>/wv-backup.db`. Compare the copy's rows with the
live database's, which `db query` reads.

## Gotchas

- `atc backup` replaces any file at the path it gets, so give it a path in the run's home.
- `down` removes the run's home, and the copy with it.
