# Daemon config reload

On `SIGHUP`, the daemon tries to reread `config.json` and apply new agent adapters, spawn defaults,
and event hooks. Reload leaves each session's held adapter in place, even when the user edits or
removes its agent entry. The daemon can change which execution target it picks by default, but it
builds the targets themselves at startup. If the daemon serves TCP, the same signal refreshes its
listener tokens independently of the config file.

```mermaid
flowchart LR
    Signal[Daemon receives SIGHUP] --> Tokens[Refresh tokens if serving TCP]
    Tokens --> Config[Read config and build adapters]
    Config -->|Ready to apply| Live[Replace adapters, default agent, and event hooks]
    Config -->|Cannot load or build| Keep[Keep active config]
    Live -->|Named default to apply| Default[Check against targets built at startup]
```

An agent adapter tells the daemon how to launch an agent and interpret its output and reports. An
execution target names where the daemon can run a session, using a provider that carries out the
work there.

## Reloaded settings

Build the replacement adapters before publishing them, so a construction failure leaves the active
config in use. The daemon reports the cause and keeps the active config if the loader reports an
unreadable or malformed file. If the initial check finds the file missing, the daemon stops the
reload before the startup loader can substitute first-run defaults. The daemon reports invalid
`agents` entries and builds adapters from the entries that passed validation, so an invalid edit can
remove an agent from the spawn list.

The daemon picks the default agent from the accepted `agents` entries when the list is nonempty.
Clients can reread their view of the registry and defaults through `agents.list` without
reconnecting. The `configRevision` describes the daemon's spawn catalog, so a hook-only edit can
leave the revision unchanged. The daemon uses the reloaded `hooks` for later events from existing
and new sessions. Hook commands already started keep their original timeout.

If the user sets `defaultTarget`, it must name a target accepted by the config parser, and the
running daemon must already have built a provider for that ID. If either check fails, the daemon
reports the problem and keeps the previous default while applying the other reloadable settings. If
parsing yields no default and no `defaultTarget` error, the daemon clears its default. A spawn that
relies on the cleared default fails with `target_config_invalid`.

## Session adapters

While a session holds its spawn adapter, the daemon uses it for lookups, including later headless
turns. Keep session lookups tied to the held adapter, so those sessions keep their agent features
even if the daemon refuses a new spawn for the removed agent with `unsupported`. A session without a
held adapter looks up its agent ID in the current registry.

When the daemon restores a saved session record, it looks up the saved agent ID in the current
registry and holds the adapter if it finds one. It cannot revive a session under another agent if
that ID is missing. Terminal adoption, which brings a stopped or headless session back to a
terminal, also selects from the current registry. A missing adapter at the resume check makes
`session.adopt` return `session_dead`. Adoption pins the selected adapter only after the daemon has
a terminal handle. Adoption checks the current adapter's configured plugin folders and the session's
saved folder overrides, so an invalid saved override can still block adoption after the user edits
the config.

## Settings read at startup

Restart the daemon to rebuild the target registry or apply changes to `sources`, `principals`,
`workspaces`, or `restoreFleetOnRestart`. The daemon keeps the target providers, their configuration
errors, and the services it set up at startup, so reloading a corrected file cannot repair a
provider that failed to build. New adapters that read `authProfiles` use the reloaded profiles,
while target providers keep the setup from startup. Keep daemon-owned session stores outside the
adapter rebuild so a reload cannot open a session's store twice.

The TCP listener keeps its startup address, port, and token file path. On reload, the listener
closes authenticated connections whose token was removed and checks new handshakes against the
current tokens. If the token file fails to load, the listener closes authenticated connections and
refuses new handshakes until a reload succeeds. This can happen even when the daemon rejects the
config file, because the signal runs the token refresh separately.
