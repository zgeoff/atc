# Execution targets

The daemon records the target name and identity when it lists a new session. Before reviving a
session or destroying its host, the daemon checks that the saved identity matches the current target
and that the provider supports the operation. The provider can still refuse at the host. To resize,
the daemon checks the provider's resize capability and uses the open terminal directly.

```mermaid
flowchart LR
    Spawn["Spawn request"] --> Select["Select target by name"]
    Existing["Revive or destroy host"] -->|With saved identity| Check["Check target and capability"]
    Select --> Check
    Check --> Provider["Provider operation"]
    Check --> Refusal["Target refusal"]
    Provider -->|Daemon lists session| Save["Queue fleet write"]
```

An execution target is a named configuration for running sessions on the daemon's machine or in a
guest. A provider implements the operations for that target. The target identity is a fingerprint of
the provider kind and selected options. The provider uses the host key to identify the session's
host.

See [request authority](../access/request-authority.md) for who can use a target,
[runtime credentials](../access/runtime-credentials.md) for guest launch credentials, and
[session recovery](../sessions/recovery.md) for when the daemon reattaches or resumes a session.

## Target selection

The daemon builds its target registry at startup. It supplies the built-in `local` target when the
startup config omits `targets`. If you set `targets`, the daemon uses only that map. Include `local`
in the map to keep it available. Without a session grant, the daemon spawns on the requested target
or `defaultTarget`. At startup, the daemon defaults to `local` when the config omits `defaultTarget`
and the registry has `local`. With a session grant, the daemon spawns on the granted target.

The daemon blocks execution, including on `local`, if the startup config file is unreadable or
malformed or the startup `targets` map is invalid. If the startup default is invalid, you must
request a valid target by name. If a startup entry is invalid, you can still use the other valid
targets. The daemon drops both targets when their Sprites name prefixes overlap, because a connector
policy for one prefix could admit hosts on the other target.

The execution check reports applicable configuration errors as `target_config_invalid`. For a new
spawn without a configuration error, it returns `unknown_target` if the target is missing from the
registry and `target_unavailable` if the provider is missing. The daemon lists a target as available
if it built a provider. The host can still be unreachable. See
[configuration reload](./config-reload.md) for changes the running daemon can apply.

## Session binding

The daemon keeps the target name and `targetIdentity` in memory and includes them in fleet writes.
An existing session stays on its saved target when you change the default or add another target. The
daemon hashes the included options with their keys sorted and prefixes the hash with the provider
kind and any rule version. A provider can declare a versioned rule that excludes options that do not
select an existing host. Docker uses `image` when creating a host. You can change `image` without
breaking existing bindings. Keep options that select existing hosts in the identity. Keep the
display label separate from those options.

The daemon uses the session ID as the host key unless the parent has the same target name and
identity and the provider supports suspending or destroying hosts. In that case the child keeps the
parent's host key, and the daemon saves it separately from the child's session ID. The provider uses
the host key to reach the shared host, and the daemon reserves host destruction for the owning
session.

## Restore and existing hosts

When loading a session from the fleet, the daemon fills a missing target or identity with the
corresponding built-in local value. After checking configuration and finding the target, the
execution check returns `target_changed` for an identity mismatch, preventing a revive or host
destruction on the new configuration. The daemon leaves sessions with that refusal out of the
target's current display group.

During restore, the daemon can upgrade an unversioned identity of the same provider kind when the
provider declares a versioned rule and confirms the existing host at the session's host key. Keep
the host confirmation read-only. The daemon keeps the old binding if the host is missing or
unreachable. The daemon still refuses a versioned mismatch even when the new target has a host of
the same name.

Keep host checks in the provider even when the target identity matches. During host preparation,
Docker checks volume and container ownership, Sprites checks the ownership record of an existing
sprite, and imp takes a lease.

## Operation capabilities

Use the saved binding when adding a session operation that selects a provider to act on its host.
Look up the current provider by target name. For a matching binding, the check returns
`unsupported_operation` if the provider lacks the capability. Some paths use a capability without
running that check. When resizing a terminal, the daemon reads the resize flag and uses the
session's open terminal handle.

To materialize a [workspace](./workspaces.md) at spawn, the daemon needs both command execution and
transfer. A remote spawn also requires the relay capability before host setup, because the daemon
needs a path for hooks to report back.

Remote harnesses get an explicit launch environment and inherit none of the daemon's environment.

Before stopping an open terminal, `session.kill` checks for suspension when the session owns a host
that supports it. For other open terminals, `session.kill` checks whether the provider can kill the
terminal process.

For a headless spawn, the daemon needs an adapter that can run headless and a provider that
advertises headless support and can start a process. Require the provider to advertise headless
support even if it can run host commands. For a terminal spawn, the daemon needs an adapter that can
launch in a terminal.
