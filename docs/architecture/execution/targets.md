# Execution targets

The daemon binds a session to the execution target it selects at spawn. It uses the target's name
and identity to detect when that name leads to a different configuration for reaching the host. An
operation such as reviving a session needs both a matching identity and a provider that supports the
operation. The provider can still refuse the operation when it reaches the host.

```mermaid
flowchart LR
    Spawn["Spawn request"] --> Select["Select target by name"]
    Fleet["Saved session binding"] --> Check["Check target binding and capability"]
    Select --> Check
    Check --> Provider["Provider operation"]
    Check --> Refusal["Target refusal"]
    Provider -->|Daemon lists session| Save["Queue fleet write"]
```

An execution target is a named configuration for running sessions on the daemon's machine or in a
guest. A provider implements the operations for that target. The target identity is a fingerprint of
the provider kind and selected options. The host key tells the provider which host the session uses.

See [request authority](../access/request-authority.md) for who can use a target,
[runtime credentials](../access/runtime-credentials.md) for which credentials admit a guest launch,
and [session recovery](../sessions/recovery.md) for when the daemon reattaches or resumes a session.

## Target selection

The daemon builds its target registry at startup. It supplies the built-in `local` target when the
startup config omits `targets`. A startup map replaces that set, so leaving `local` out removes that
choice. An ordinary spawn uses the requested target or `defaultTarget`. At startup, the daemon
defaults to `local` when the config omits `defaultTarget` and the registry has `local`. A spawn
through a session grant uses the granted target.

An unreadable or malformed startup config file or an invalid startup `targets` map blocks execution
even on `local`. A bad startup default blocks a spawn that relies on it, while an explicit valid
target can still run. A bad startup entry blocks that target while leaving other valid entries
usable. The daemon drops both targets when their Sprites name prefixes overlap, because a connector
policy for one prefix could admit hosts on the other target.

The execution check reports applicable configuration errors as `target_config_invalid`. For a new
spawn without a configuration error, it reports an absent registry entry as `unknown_target` and a
missing provider as `target_unavailable`. Availability in the target list means the daemon built a
provider. The host can still be unreachable. See [configuration reload](./config-reload.md) for
changes the running daemon can apply.

## Session binding

The daemon keeps the target name and `targetIdentity` in memory and includes them in fleet writes.
Changing the default or adding another target therefore leaves an existing session on its saved
target. The daemon hashes the included options with their keys sorted and prefixes the hash with the
provider kind and any rule version. A provider can declare a versioned rule that excludes options
that do not select an existing host. Docker's `image`, for example, affects what the provider
creates and can change without breaking existing bindings. Keep options that select existing hosts
in the identity. A display label is separate from those options.

The daemon uses the session ID as the host key unless the parent has the same target name and
identity and the provider supports suspending or destroying hosts. In that case the child keeps the
parent's host key, and the daemon saves it separately from the child's session ID. That distinction
lets the provider reach the shared host and lets the daemon reserve host destruction for the session
that owns it.

## Restore and existing hosts

When loading a session from the fleet, the daemon fills a missing target or identity with the
corresponding built-in local value. After checking configuration and finding the target, the
execution check returns `target_changed` for an identity mismatch, preventing a revive or host
destruction on the new configuration. A session reported with that refusal stays out of the target's
current display group.

Restore can upgrade an unversioned identity of the same provider kind when the provider declares a
versioned rule and confirms the existing host at the session's host key. Keep that check read-only.
An absent or unreachable host leaves the old binding in place, and a versioned mismatch stays
refused even when the new target has a host of the same name.

The configuration match leaves host checks to the provider. During host preparation, Docker checks
volume and container ownership, Sprites checks the ownership record of an existing sprite, and imp
takes a lease. Keep those checks even when the target identity matches.

## Operation capabilities

Use the saved binding when adding a session operation that selects a provider to act on its host.
Look up the current provider by target name. For a matching binding, the check returns
`unsupported_operation` if the provider lacks the capability. Some paths use a capability without
running that check. For example, terminal resize reads the resize flag and uses the session's open
terminal handle.

A spawn that materializes a [workspace](./workspaces.md) requires both command execution and
transfer. A remote spawn also requires the relay capability before host setup, because the daemon
needs a path for hooks to report back. Before stopping an open terminal, `session.kill` checks for
suspension when the session owns a host that supports it. For other open terminals, `session.kill`
checks whether the provider can kill the terminal process.

The provider and the agent adapter both constrain the launch mode. A headless spawn needs an adapter
that can run headless and a provider that advertises headless support and can start a process. A
terminal spawn needs an adapter that can launch in a terminal. A provider's ability to run host
commands does not grant headless support.
