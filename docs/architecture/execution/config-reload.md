# Daemon config reload

On `SIGHUP`, the daemon tries to reread `config.json` and apply new agent adapters, spawn defaults,
and event hooks. The daemon keeps each session's pinned adapter. It can switch its default execution
target among the targets it built at startup. If the daemon serves TCP, it refreshes its listener
tokens on the same signal, independently of the config file.

```mermaid
flowchart LR
    Signal[Daemon receives SIGHUP] --> Tokens[Refresh tokens if serving TCP]
    Tokens --> Config[Read config and build adapters]
    Config -->|Ready to apply| Live[Replace adapters, default agent, and event hooks]
    Config -->|Cannot load or build| Keep[Keep active config]
    Live -->|Named default to apply| Default[Check against targets built at startup]
```

The daemon uses an agent adapter to launch an agent and interpret its output and reports. The daemon
runs a session through a provider at the place named by its execution target.

Read about [execution target selection](./targets.md#target-selection),
[session recovery](../sessions/recovery.md), and
[rotating daemon listener tokens](../../guides/gateway.md#rotating-a-token).

## Reloaded settings

Build the replacement adapters before publishing them, so a construction failure leaves the active
config in use. If the loader reports an unreadable or malformed file, the daemon reports the cause
and keeps the active config. If the daemon finds the file missing at its initial check, it stops the
reload before the startup loader can substitute first-run defaults. The daemon reports invalid
`agents` entries and builds adapters from the entries that passed validation, so an invalid edit can
remove an agent from the spawn list.

The daemon picks the default agent from the accepted `agents` entries when the list is nonempty.
Clients can reread the registry and defaults through `agents.list` without reconnecting. The daemon
uses `configRevision` to track its spawn catalog, so editing only hooks can leave the revision
unchanged. The daemon uses the reloaded `hooks` for later events from existing and new sessions.
Hook commands keep the timeout they started with.

If you set `defaultTarget`, choose a target that the config parser accepts. The running daemon must
have built a provider for that target ID. If either check fails, the daemon reports the problem and
keeps the previous default while applying the other reloadable settings. If the parser returns no
default and no `defaultTarget` error, the daemon clears its default. If you try to spawn a session
using the cleared default, the daemon returns `target_config_invalid`.

## Renamed settings

Every process that loads `config.json` moves each old setting to its current name before it
validates the file, so no later code reads an old name. No old name is also a current name, so the
file needs no version number. The moves run in a fixed order, and each may read what an earlier one
wrote, so a new move goes last. A dotfiles tool can put the old file back at any time, so every load
runs every move, and each move leaves its own result unchanged.

Only the daemon and the commands that can boot it write the moved settings back to the file, because
each has somewhere to report the change: the daemon its log, and a command the terminal it runs in.
A daemon that a command boots has no log, so the command writes before it boots one. Every other
command moves the settings in memory and leaves the file alone.

The writer first stores the old text beside the file under a name made from that text, so the same
old file never gets a second backup. It then replaces the file in one rename, so another atc never
reads half a file. It skips the rename when the file no longer holds the text it read. An edit saved
between that last check and the rename is lost.

A file that sets both an old name and its current one is refused, because no rule says which value
the user meant.

## Session adapters

While the session holds its spawn adapter, use that adapter for lookups, including during later
headless turns. The session keeps its agent features even if the daemon returns `unsupported` when
you try to spawn the removed agent. If the session holds no adapter, the daemon looks up its agent
ID in the current registry.

When the daemon restores a saved session record, it looks up the saved agent ID in the current
registry and holds the adapter if it finds one. If that ID is missing, the daemon cannot revive the
session under another agent. When you adopt a stopped or headless session back into a terminal, the
daemon selects the adapter from the current registry. If the daemon finds no adapter at the resume
check, `session.adopt` returns `session_dead`. The daemon pins the selected adapter only after it
has a terminal handle. The daemon checks both the plugin folders configured for the current adapter
and the session's saved folder overrides, so an invalid saved override can still block adoption
after you edit the config.

## Settings read at startup

Restart the daemon to rebuild the target registry or apply changes to `sources`, `principals`,
`workspaces`, or `restoreFleetOnRestart`. The daemon keeps its startup services, its target
providers and their startup settings, and any provider configuration errors. Reloading a corrected
file cannot repair a provider that failed to build. New adapters that read `authProfiles` use the
reloaded profiles.

## Listener tokens

The TCP listener keeps its startup address, port, and token file path. On reload, the listener
closes authenticated connections whose token was removed and checks new handshakes against the
current tokens. If the token file fails to load, the listener closes authenticated connections and
refuses new handshakes until a reload succeeds. The daemon refreshes tokens separately from the
config reload, so the listener can close connections and refuse handshakes even when the daemon
rejects the config file.
