# Runtime credentials

The daemon binds brokered credentials to a guest that can host several sessions. The credential
broker holds the secret values and grants their use to that guest. The daemon keeps a durable record
of the binding and checks it before it admits a brokered agent start or terminal reconnect. The
daemon can use the binding to block future requests while the guest still has grants or a process is
still running.

```mermaid
flowchart LR
    Plan[Brokered start or terminal reconnect] --> Admission[Daemon admission]
    Binding[(Runtime auth binding)] --> Admission
    Admission -->|Launch ticket| Provider[Execution provider]
    Provider -->|Check ticket at first send| Impd[impd]
    Impd --> Guest[Guest]
    Broker[Credential broker] -->|Grants| Guest
```

In the runtime auth binding, the daemon records the guest's name, its broker-assigned ID once known,
the expected use of the guest's secrets, and the revision of that selection. A grant lets one guest
use one named broker secret. The execution provider can send one request per launch ticket. The
daemon can withdraw the ticket before the provider sends the request.

See [Execution targets](../execution/targets.md) for how the daemon identifies the target that hosts
the guest. See [Request authority](./request-authority.md) for who can ask the daemon to change the
binding, and [Session recovery](../sessions/recovery.md) for when the daemon reconnects to or
resumes a session.

## Broker authority

The daemon resolves the agent's selected `authProfiles` with their dependencies. It refuses missing
or cyclic dependencies and conflicting uses of secrets, environment variables or telemetry. Before
provisioning, verifying a selection or applying a rebind, the daemon checks the broker version and
requires a management token whose scope covers the guest and stays inside the target's host
namespace. It checks grant authority and compatible secret kinds, rejects shared hosts across
selected secrets and compares rules for broker kinds other than `github` and `github-app`.

## Scoped GitHub App grants

A `github-app` profile names one role: a broker secret that holds a GitHub App's key and that role's
permissions. Each grant of it carries a scope, the owner of the repos its tokens cover and their
bare names, so the guest never holds a token and reaches only those repos over git, REST and
GraphQL. impd finds the App's installation on that owner when it mints a token, so one secret serves
every account the App is installed on.

The binding carries the scope of each `github-app` secret: the owner of the host's GitHub repo, with
every repo for a profile with `repos: 'all'`, and the repo's bare name for a profile with
`repos: 'session'`. The host's repo is the repo of the session that readied the host, read from its
workspace's remote URL, so every session on one guest shares one scope. A session whose workspace
has no GitHub repo gets no grant from either profile, because it has no owner to grant. Its binding
leaves that secret out, so the daemon expects no such grant on its guest.

A guest holds one scope per secret. A sub-session with a `session` profile joins its parent's guest
only when its repo, owner included, is the guest's repo. A sub-session with an `all` profile joins
only when its repo's owner is the owner of the guest's repo. Otherwise the sub-session takes a guest
of its own. A sub-session spawned with no workspace source takes the repo of its parent's guest and
joins it. A rebind compares the owner as well as the repos, as [rebinds](#rebinding-a-guest) say.

Before the daemon provisions, verifies or rebinds a binding that selects a `github-app` profile, it
requires the broker's `grantScopes` feature, even when the binding carries no scope because the
workspace has no GitHub repo. An impd without it drops a grant's scope unread and grants every repo
of the installation, so the launch fails with `host_unavailable`, naming the feature. Each scoped
grant that provisioning or a rebind makes goes with an empty filter, which clears a filter an
earlier grant left. Only a rollback grants a filter back. See the
[brokered credentials guide](../../guides/configuration/brokered-credentials.md) for a `github-app`
profile's config.

The agent receives placeholders and any sign-in metadata it needs to use the broker. The daemon
refuses launch settings that it detects would override that route, including project settings where
the adapter checks them. If the agent drops brokered auth, the daemon still blocks an unbrokered
launch while a binding remains because grants could survive the config change. A
[Sprites connector](../../decisions/0001-sprites-credentials-through-connectors.md) admits sprites
by name prefix, so you can affect every matching sprite when you change the connector's policy. The
daemon verifies the routes and refuses per-guest revoke and rebind requests for those targets.

## Provisioning a guest

```mermaid
flowchart LR
    Attempt["Record provisioning attempt"] --> Create["Create guest"]
    Create --> Add["Record each grant before adding it"]
    Add --> Setup["Finish initial session setup"]
    Setup --> Ready["Mark binding ready"]
    Add -->|Grant fails| Rollback["Roll back provisioning"]
```

The daemon refuses to use a guest that already exists under the planned name. It also refuses to use
a guest that holds grants at creation. If a grant call fails, the daemon waits for outstanding grant
calls to finish before cleanup so that the broker cannot add a grant during rollback. During
rollback, the daemon destroys a guest only if it recorded creating the guest during the attempt and
the broker confirms the guest's identity. If the guest appears after an unanswered create request,
you may have to resolve a blocked record. On startup, the daemon tries to roll back unfinished
initial provisioning for orphaned guests on targets with a broker. If the daemon stopped before
marking a guest ready, the guest can remain in provisioning while it is still listed in the fleet.

The daemon can admit the start that initiated provisioning. It marks the matching attempt ready
after the initial terminal starts, or after setup for a headless session. Check that the attempt
matches before marking it ready so that a late completion cannot clear a revocation or finish
another attempt. Before setting up the workspace for a sub-session joining a bound guest, the daemon
requires the sub-session to match the guest's ready binding. During ordinary reuse, the daemon
checks the guest's name and ID and refuses missing or extra grants. By returning
`auth_grant_missing`, the daemon leaves a revocation made outside atc in effect.

## Launch admission

The daemon takes the same per-guest lock for binding changes, brokered terminal starts, terminal
reconnects and headless turn starts. Under that lock, it checks the binding state. For a start, it
also checks the revision and hash used to plan the start. The daemon can accept an older revision
for an attach request because the request rejoins an existing process. The Imp provider checks the
ticket at its first send, outside the lock, and releases unused tickets when it abandons the
connection. Keep the check at the first send so that a revoke, forget or explicit rebind can stop a
request while its connection opens. Once the provider sends a request, the request can continue. On
a brokered start, the Imp provider asks `impd` to require a ready broker, so an admitted terminal
start can still end in `broker_not_ready`.

## Rebinding a guest

```mermaid
flowchart LR
    Plan["Stage next binding revision"] --> Grants["Apply grant changes"]
    Grants -->|Complete| Ready["Mark revision ready"]
    Grants -->|Failure or interruption| Blocked["Keep admissions blocked"]
```

Use an explicit rebind to apply the current selection to the recorded guest. Once the daemon records
the guest ID, you can rebind to recover a revoked guest or a listed guest left in initial
provisioning. See [how to rebind a session](../../guides/using-atc.md#agents-that-drive-agents).

During ordinary verification, the daemon can update an older representation of the same selection in
place and keep the revision. If the daemon finds that the effective selection differs from a ready
binding, it returns `auth_rebind_required` unless the target enables `rebindChangedAuth` and the
sessions sharing the guest use one agent. During verification, the daemon refuses to rebind if a
grant that both selections require is missing or a grant outside the recorded selection remains. The
daemon preserves issued tickets during verification and withdraws outstanding tickets during an
explicit rebind.

The daemon stages the next revision under the admission lock. If the grant changes fail or the
daemon stops during a rebind, the daemon keeps the previous revision on record. A rebind reads each
held grant's scope and filter. It grants a scoped secret again when the held scope differs from the
binding's or the grant holds a filter, and leaves a matching grant alone. Granting again replaces
the held scope and filter, so before it grants, the daemon records them in the grant's ledger row.

During cleanup, the daemon removes only the grants it added in the failed attempt. That keeps the
grants that predate the attempt, and lets the cleanup run again after a restart. For each grant the
attempt granted again, it grants back the scope and filter recorded in the grant's row, which are
what the guest held before the attempt. A grant the attempt kept stays as it was. When the broker
refuses that restore, the guest keeps the attempt's scope, and the failed rebind blocks every launch
until the next rebind. That rebind's cleanup tries the restore again before it starts. Grants
removed during the attempt stay removed.

A launch refuses a guest that holds a scoped grant under another scope than its binding gives, with
`auth_grants_mismatch`. A rebind that succeeds grants the binding's scope, and the launch then
proceeds. Running processes keep their launch settings. Restart them to pick up the changed
settings.

## Revocation and forget

The daemon records `revocation_pending` before trying to remove the grants named in the binding or
the grant records. The daemon blocks admissions for the whole guest in that state even if the broker
is unreachable. When the daemon verifies a recorded guest ID during cleanup, it checks management
authority over the name before treating a missing guest as gone because a token without access can
get the same answer. The daemon refuses a different guest ID under that name. The daemon can clean
up with a token that still grants management authority over the guest even if the token has lost the
right to grant the original secrets.

When the daemon revokes access, it leaves the guest and its processes in place. The daemon records
`revoked` when the broker has confirmed that the recorded grants are gone or the recorded guest is
absent. If any grant remains unconfirmed, the daemon returns `auth_revocation_pending` and leaves
the guest blocked. When you ask the daemon to forget a bound guest with a recorded ID, it confirms
that the guest is gone before removing the binding and grant records. Before destroying by host key,
check that the key still resolves to the recorded name so a prefix change cannot redirect
destruction. Keep the records when destruction cannot be confirmed, so a retry retains the evidence
needed to settle the request.
