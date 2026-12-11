# Runtime credentials

The daemon binds brokered credentials to a guest that can host several sessions. The credential
broker holds the secret values and grants their use to that guest. The daemon keeps a durable record
of the binding and checks it before it admits a brokered agent start or terminal reconnect. A
binding can block future requests while the guest may still have grants or a process may still be
running.

```mermaid
flowchart LR
    Plan[Brokered start or terminal reconnect] --> Admission[Daemon admission]
    Binding[(Runtime auth binding)] --> Admission
    Admission -->|Launch ticket| Provider[Execution provider]
    Provider -->|Check ticket at first send| Impd[impd]
    Impd --> Guest[Guest]
    Broker[Credential broker] -->|Grants| Guest
```

A runtime auth binding records the guest's name, its broker-assigned ID once known, the expected use
of its secrets, and the revision of that selection. A grant lets one guest use one named broker
secret. A launch ticket gives the execution provider permission to send one request, subject to
withdrawal before the send.

[Execution targets](../execution/targets.md) explains how the daemon identifies the target that
hosts the guest. [Request authority](./request-authority.md) covers who can ask the daemon to change
the binding. [Session recovery](../sessions/recovery.md) covers when the daemon reconnects to or
resumes a session.

## Broker authority

The daemon resolves the agent's selected `authProfiles` with their dependencies. It refuses missing
or cyclic dependencies and conflicting uses of secrets, environment variables or telemetry. Before
provisioning, verifying a selection or applying a rebind, the daemon checks the broker version and
requires a management token whose scope covers the guest and stays inside the target's host
namespace. It checks grant authority and compatible secret kinds, rejects shared hosts across
selected secrets and compares rules for non-`github` broker kinds.

The agent receives placeholders and any sign-in metadata it needs to use the broker. The daemon
refuses launch settings that it detects would override that route, including project settings where
the adapter checks them. If the agent drops brokered auth, a remaining binding still blocks an
unbrokered launch because grants could survive the config change. Routed credentials, such as
Sprites connectors, follow the provider's policy. The daemon verifies the routes and refuses
per-guest revoke and rebind requests for those targets.

## Provisioning a guest

The daemon records the provisioning attempt before creating the guest and the intended grants before
asking the broker to add them. It refuses an existing guest under the planned name or a newly
created guest that already holds grants. On grant failure, it waits for outstanding grant calls to
settle before cleanup so that an add cannot race the rollback. Rollback destroys a guest only when
the attempt recorded creating it and the broker confirms its identity. A guest that appears after an
unanswered create can therefore leave a blocked record for the user to resolve. On startup, the
daemon tries to roll back unfinished initial provisioning for orphaned guests on targets with a
broker. A guest still listed in the fleet can remain in provisioning if the daemon stopped before
marking it ready.

The initial provisioning attempt can admit its own start. The daemon marks the matching attempt
ready after the initial terminal starts, or after setup for a headless session. Keep the attempt
check when marking it ready so that a late completion cannot clear a revoke or finish another
attempt. A sub-session joining a bound guest must match its ready binding before workspace setup
begins. Ordinary reuse checks the guest's name and ID and refuses missing or extra grants. In
particular, `auth_grant_missing` leaves a revocation made outside atc in effect.

## Launch admission

Brokered terminal starts, terminal reconnects and headless turn starts use the same per-guest lock
as binding changes. Under that lock the daemon checks the binding state and, for a start, the
revision and hash used to plan it. An attach request can use an older revision because it rejoins an
existing process. The Imp provider checks the ticket at its first send, outside the lock, and
releases unused tickets when it abandons the connection. Keep the check at the send so that a
revoke, forget or explicit rebind can stop a request while its connection opens. A request already
sent can continue. Brokered Imp starts ask `impd` to require a ready broker, so an admitted terminal
start can end in `broker_not_ready`.

## Rebinding a guest

An explicit `atc session rebind` applies the current selection to the recorded guest. It can recover
a revoked guest or a listed guest left in initial provisioning once the guest ID is recorded.
Ordinary verification can update an older representation of the same selection in place, keeping the
revision. When verifying an effective selection that differs from a ready binding, the daemon
returns `auth_rebind_required` unless the target enables `rebindChangedAuth` and the sessions
sharing the guest use one agent. During verification, the daemon refuses to rebind if a grant both
selections share is missing or a grant outside the recorded selection remains. It preserves tickets
already issued. An explicit rebind withdraws outstanding tickets.

The daemon stages the next revision under the admission lock and makes it ready after adding the
required grants and removing the dropped ones. If the grant changes fail or the daemon stops
mid-rebind, the previous revision stays recorded and the binding stays blocked for new admissions.
Cleanup targets grants added by the failed attempt, so it can retry after a restart without removing
grants that predated that attempt. Grants already removed stay removed. Running processes keep their
launch settings, so a binding revision can advance while those processes still need a restart to
pick up the new settings.

## Revocation and forget

The daemon records `revocation_pending` before trying to remove the grants named by the binding or
the grant records. This blocks admissions for the whole guest even if the broker is unreachable.
When cleanup verifies a recorded guest ID, it checks management authority over the name before
treating a missing guest as gone, because a token without access can get the same answer. It refuses
a different guest ID under that name. Cleanup can proceed if the token still manages the guest but
has lost the right to grant the original secrets.

Revocation leaves the guest and its processes in place. The daemon records `revoked` when the broker
has confirmed that the recorded grants are gone or the recorded guest is absent. If any grant
remains unconfirmed, the daemon returns `auth_revocation_pending` and leaves the guest blocked.
Forgetting a bound guest with a recorded ID removes the binding and grant records after confirming
that the guest is gone. Before destroying by host key, check that the key still resolves to the
recorded name so a prefix change cannot redirect destruction. Keep the records when destruction
cannot be confirmed, so a retry retains the evidence needed to settle the request.
