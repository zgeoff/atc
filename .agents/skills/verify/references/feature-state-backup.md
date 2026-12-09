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

Spawn a session so the database holds a row, back it up, then read the copy's rows and its file
mode:

```wringer
bun verify action spawn-session --name wv-backup
bun verify cli run -- backup /tmp/atc-verify-backup.db
bun verify exec -- sqlite3 -readonly /tmp/atc-verify-backup.db "select name, exited from fleet"
bun verify exec -- stat -c %a /tmp/atc-verify-backup.db
```

Compare the copy's rows with the live database's, which `db query` reads. Remove the copy with
`bun verify exec -- rm /tmp/atc-verify-backup.db` when you are done.

## Gotchas

- Give an absolute path, such as one under `/tmp`, so you know where the copy lands.
- The copy is one file of the run's host, outside the run's home, so `down` leaves it behind.
